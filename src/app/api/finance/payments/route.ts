import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth, jsonSuccess, jsonError } from "@/lib/serverAuth";

class PaymentRouteError extends Error {
  code: string;
  status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function calculateBillingWindow(
  amountPaid: number,
  amountDue: number,
  month: string,
): string {
  const isFullyPaid = amountPaid >= amountDue && amountDue > 0;
  const now = new Date();
  const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const dayOfMonth = now.getDate();

  if (isFullyPaid) {
    return dayOfMonth <= 5 && month === currentMonthStr
      ? "WITHIN_WINDOW"
      : "AFTER_WINDOW";
  }

  if (
    month < currentMonthStr ||
    (month === currentMonthStr && dayOfMonth > 5)
  ) {
    return "OVERDUE";
  }

  return "UNPAID";
}

export async function GET(request: NextRequest) {
  try {
    const authResult = await requireAuth(["TEACHER", "SUPER_ADMIN"]);
    if ("errorResponse" in authResult) return authResult.errorResponse;
    const { role, teacherId } = authResult.auth;

    const { searchParams } = new URL(request.url);
    const studentId = searchParams.get("studentId")?.trim() || "";
    const monthlyFeeId = searchParams.get("monthlyFeeId")?.trim() || "";

    const where: Record<string, unknown> = {
      ...(role !== "SUPER_ADMIN" ? { teacherId } : {}),
      ...(studentId ? { studentId } : {}),
      ...(monthlyFeeId ? { monthlyFeeId } : {}),
    };

    const payments = await prisma.payment.findMany({
      where,
      include: {
        student: { select: { id: true, name: true } },
      },
      orderBy: { date: "desc" },
    });

    return jsonSuccess(payments);
  } catch (error) {
    console.error("List Payments Error:", error);
    return jsonError("فشل في جلب قائمة المدفوعات", "SERVER_ERROR", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAuth(["TEACHER"]);
    if ("errorResponse" in authResult) return authResult.errorResponse;
    const { teacherId } = authResult.auth;

    if (!teacherId) {
      return jsonError("المعلم غير محدد", "FORBIDDEN", 403);
    }

    const body = await request.json();
    const studentId = typeof body.studentId === "string" ? body.studentId.trim() : "";
    const rawFeeId = body.monthlyFeeId ?? body.feeId;
    const monthlyFeeId =
      typeof rawFeeId === "string" && rawFeeId.trim() ? rawFeeId.trim() : null;
    const groupId =
      typeof body.groupId === "string" && body.groupId.trim()
        ? body.groupId.trim()
        : null;
    const month = typeof body.month === "string" ? body.month.trim() : "";
    const amount = Number(body.amount);
    const notes = body.notes ? String(body.notes) : null;

    if (!studentId || !Number.isFinite(amount) || amount <= 0) {
      return jsonError("الطالب ومبلغ صالح مطلوبان", "BAD_REQUEST", 400);
    }

    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      return jsonError("صيغة الشهر غير صالحة", "BAD_REQUEST", 400);
    }

    const effectiveTeacherId = teacherId;
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

    const payment = await prisma.$transaction(async (tx) => {
      const studentExists = await tx.studentProfile.findFirst({
        where: { id: studentId, teacherId: effectiveTeacherId },
        select: { id: true },
      });
      if (!studentExists) {
        throw new PaymentRouteError(
          "الطالب غير موجود أو غير مرتبط بهذا المعلم",
          "NOT_FOUND",
          404,
        );
      }

      let verifiedGroup: { id: string; defaultMonthlyFee: number } | null = null;
      let verifiedMembership: { monthlyFeeOverride: number | null } | null = null;

      if (groupId) {
        const group = await tx.group.findFirst({
          where: { id: groupId, teacherId: effectiveTeacherId },
          select: { id: true, defaultMonthlyFee: true },
        });
        if (!group) {
          throw new PaymentRouteError(
            "المجموعة غير موجودة أو غير مرتبطة بهذا المعلم",
            "NOT_FOUND",
            404,
          );
        }

        const membership = await tx.groupMember.findUnique({
          where: {
            groupId_studentId: {
              groupId,
              studentId,
            },
          },
          select: { monthlyFeeOverride: true },
        });
        if (!membership) {
          throw new PaymentRouteError(
            "الطالب غير مسجل في هذه المجموعة",
            "BAD_REQUEST",
            400,
          );
        }

        verifiedGroup = group;
        verifiedMembership = membership;
      }

      let fee = null;
      if (monthlyFeeId) {
        fee = await tx.monthlyFee.findFirst({
          where: {
            id: monthlyFeeId,
            teacherId: effectiveTeacherId,
            studentId,
          },
        });
        if (!fee) {
          throw new PaymentRouteError(
            "سجل الرسوم الشهرية غير موجود أو لا يطابق الطالب",
            "NOT_FOUND",
            404,
          );
        }
        if (month && fee.month !== month) {
          throw new PaymentRouteError(
            "سجل الرسوم الشهرية لا يطابق الشهر المحدد",
            "BAD_REQUEST",
            400,
          );
        }
      } else {
        const targetMonth = month || currentMonth;
        let resolvedGroupId: string | null = verifiedGroup?.id ?? null;
        let amountDue =
          verifiedMembership?.monthlyFeeOverride ??
          verifiedGroup?.defaultMonthlyFee ??
          0;

        if (!verifiedGroup) {
          const fallbackMembership = await tx.groupMember.findFirst({
            where: {
              studentId,
              group: { teacherId: effectiveTeacherId },
            },
            include: {
              group: { select: { id: true, defaultMonthlyFee: true } },
            },
            orderBy: { createdAt: "desc" },
          });
          if (fallbackMembership) {
            resolvedGroupId = fallbackMembership.group.id;
            amountDue =
              fallbackMembership.monthlyFeeOverride ??
              fallbackMembership.group.defaultMonthlyFee ??
              0;
          }
        }

        fee = await tx.monthlyFee.upsert({
          where: {
            studentId_month_teacherId: {
              studentId,
              month: targetMonth,
              teacherId: effectiveTeacherId,
            },
          },
          update: {},
          create: {
            teacherId: effectiveTeacherId,
            studentId,
            groupId: resolvedGroupId,
            month: targetMonth,
            amountDue,
            amountPaid: 0,
            status: "UNPAID",
            billingWindowStatus: calculateBillingWindow(0, amountDue, targetMonth),
          },
        });
      }

      if (!fee?.id) {
        throw new PaymentRouteError(
          "تعذر ربط الدفعة بسجل الرسوم الشهرية",
          "BAD_REQUEST",
          400,
        );
      }

      const newPaid = fee.amountPaid + amount;
      let newStatus = "UNPAID";
      if (newPaid >= fee.amountDue && fee.amountDue > 0) newStatus = "PAID";
      else if (newPaid > 0) newStatus = "PARTIAL";

      const newWindow = calculateBillingWindow(newPaid, fee.amountDue, fee.month);

      await tx.monthlyFee.update({
        where: { id: fee.id },
        data: {
          amountPaid: newPaid,
          status: newStatus,
          billingWindowStatus: newWindow,
        },
      });

      const p = await tx.payment.create({
        data: {
          teacherId: effectiveTeacherId,
          studentId,
          monthlyFeeId: fee.id,
          amount,
          notes,
        },
      });

      return p;
    });

    return jsonSuccess(payment, 201);
  } catch (error) {
    if (error instanceof PaymentRouteError) {
      return jsonError(error.message, error.code, error.status);
    }
    console.error("Create Payment Error:", error);
    return jsonError("فشل في تسجيل الدفعة", "SERVER_ERROR", 500);
  }
}
