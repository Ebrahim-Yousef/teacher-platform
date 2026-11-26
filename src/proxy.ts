import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { getJwtSecret, JWT_SECRET_ERROR } from "@/lib/jwtSecret";

// الأدوار والصفحات الرئيسية الافتراضية لكل دور
const roleDefaultPages: Record<string, string> = {
  SUPER_ADMIN: "/admin",
  TEACHER: "/teacher/dashboard",
  ASSISTANT: "/teacher/dashboard",
  STUDENT: "/student",
};

interface RouteRule {
  prefix: string;
  allowedRoles: string[];
}

// قواعد الصلاحيات حسب البادئة (مرتبة من الأكثر تحديداً إلى الأعم)
const roleRules: RouteRule[] = [
  // مسارات المشرف العام - يُسمح له فقط بمسارات /admin:
  { prefix: "/admin", allowedRoles: ["SUPER_ADMIN"] },
  { prefix: "/api/admin", allowedRoles: ["SUPER_ADMIN"] },
  // مسارات بوابة المعلم المقيدة (للمعلم فقط، لا يدخلها المساعد):
  { prefix: "/teacher/finance", allowedRoles: ["TEACHER"] },
  { prefix: "/teacher/assistants", allowedRoles: ["TEACHER"] },
  { prefix: "/teacher/settings", allowedRoles: ["TEACHER"] },
  // مسارات بوابة المعلم العامة (للمعلم والمساعد فقط - لا يدخلها SUPER_ADMIN):
  { prefix: "/teacher", allowedRoles: ["TEACHER", "ASSISTANT"] },
  // مسارات بوابة الطالب (للطالب فقط - لا يدخلها SUPER_ADMIN):
  { prefix: "/student", allowedRoles: ["STUDENT"] },
];

export async function proxy(request: NextRequest) {
  let jwtSecret: Uint8Array;
  try {
    jwtSecret = getJwtSecret();
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "SERVER_ERROR", message: JWT_SECRET_ERROR } },
      { status: 500 },
    );
  }

  const { pathname } = request.nextUrl;
  const token = request.cookies.get("session_token")?.value;
  const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  // 1. استثناء الملفات الثابتة والمصادر العامة ومسارات تسجيل الدخول/الخروج
  if (
    cleanPath.startsWith("/_next") ||
    cleanPath.startsWith("/favicon.ico") ||
    cleanPath === "/api/auth/login" ||
    cleanPath === "/api/auth/logout"
  ) {
    return NextResponse.next();
  }

  // 2. معالجة المستخدم غير المسجل (لا يوجد توكن في الكوكيز)
  if (!token) {
    // رفض مسارات الـ API
    if (cleanPath.startsWith("/api/")) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "يجب تسجيل الدخول أولاً" } },
        { status: 401 },
      );
    }

    // السماح فقط بصفحة تسجيل الدخول
    if (cleanPath === "/login") {
      return NextResponse.next();
    }

    // إعادة توجيه أي مسار آخر (بما في ذلك / و /unauthorized والمسارات المحمية) إلى /login
    const loginUrl = new URL("/login", request.url);
    const redirectResponse = NextResponse.redirect(loginUrl);
    redirectResponse.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, proxy-revalidate",
    );
    return redirectResponse;
  }

  // 3. التحقق من صلاحية الجلسة وفك تشفير التوكن
  try {
    const { payload } = await jwtVerify(token, jwtSecret);
    const userId =
      (payload.sub as string) ||
      (payload.id as string) ||
      (payload.userId as string) ||
      "";
    const userRole = String(payload.role || "STUDENT").toUpperCase();
    const userHome = roleDefaultPages[userRole] || "/login";

    // إعادة توجيه المستخدم المسجل بعيداً عن صفحة الدخول أو الجذر أو صفحة غير مصرح أو المسار العام للمدرس
    if (
      cleanPath === "/" ||
      cleanPath === "/login" ||
      cleanPath === "/unauthorized" ||
      cleanPath === "/teacher"
    ) {
      const redirectRes = NextResponse.redirect(new URL(userHome, request.url));
      redirectRes.headers.set(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, proxy-revalidate",
      );
      return redirectRes;
    }

    // التحقق من صلاحيات المسارات المحمية حسب الرتبة
    for (const rule of roleRules) {
      const isMatch = cleanPath === rule.prefix || cleanPath.startsWith(rule.prefix + "/");
      if (isMatch && !rule.allowedRoles.includes(userRole)) {
        // مسارات API تعيد 403 Forbidden
        if (cleanPath.startsWith("/api/")) {
          return NextResponse.json(
            { success: false, error: { code: "FORBIDDEN", message: "غير مصرح لك بالوصول" } },
            { status: 403 },
          );
        }

        // مسارات الصفحات: إعادة التوجيه التلقائي المباشر إلى الصفحة الرئيسية الخاصة برتبة المستخدم
        if (cleanPath !== userHome) {
          const roleRedirect = NextResponse.redirect(new URL(userHome, request.url));
          roleRedirect.headers.set(
            "Cache-Control",
            "no-store, no-cache, must-revalidate, proxy-revalidate",
          );
          return roleRedirect;
        }
      }
    }

    // تمرير بيانات الهوية في الهيدرز للـ API Routes و Server Components
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-user-id", userId);
    requestHeaders.set("x-user-role", userRole);

    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });

    // ترويسات منع التخزين المؤقت للمسارات المحمية لحظر bfcache بعد تسجيل الخروج
    if (!cleanPath.startsWith("/api/")) {
      response.headers.set(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, proxy-revalidate",
      );
      response.headers.set("Pragma", "no-cache");
      response.headers.set("Expires", "0");
    }

    return response;
  } catch {
    // عند انتهاء الجلسة أو فساد التوكن
    if (cleanPath.startsWith("/api/")) {
      const apiErrResponse = NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "الجلسة منتهية أو غير صالحة" } },
        { status: 401 },
      );
      apiErrResponse.cookies.delete("session_token");
      return apiErrResponse;
    }

    // منع الحلقات التكرارية إذا كان المسار بالفعل /login
    const response =
      cleanPath === "/login"
        ? NextResponse.next()
        : NextResponse.redirect(new URL("/login", request.url));

    // حذف التوكن المنتهي أو الفاسد
    response.cookies.delete("session_token");
    response.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, proxy-revalidate",
    );
    return response;
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
