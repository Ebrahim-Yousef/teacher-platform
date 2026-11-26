import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth, jsonSuccess, jsonError } from "@/lib/serverAuth";

// PATCH: تعطيل/تفعيل اشتراك المعلم (Subscription status: ACTIVE / EXPIRED)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const authResult = await requireAuth(["SUPER_ADMIN"]);
    if ("errorResponse" in authResult) return authResult.errorResponse;

    const { id } = await params;

    const teacher = await prisma.user.findFirst({
      where: { id, role: "TEACHER" },
      include: { subscription: true },
    });

    if (!teacher) {
      return jsonError("المعلم غير موجود", "NOT_FOUND", 404);
    }

    const body = await request.json().catch(() => ({}));
    const { isActive, status } = body as { isActive?: boolean; status?: "ACTIVE" | "EXPIRED" | "UNPAID" };

    let targetStatus: "ACTIVE" | "EXPIRED" = "ACTIVE";
    if (status) {
      targetStatus = status === "ACTIVE" ? "ACTIVE" : "EXPIRED";
    } else if (typeof isActive === "boolean") {
      targetStatus = isActive ? "ACTIVE" : "EXPIRED";
    } else {
      // Toggle
      targetStatus = teacher.subscription?.status === "ACTIVE" ? "EXPIRED" : "ACTIVE";
    }

    if (teacher.subscription) {
      await prisma.subscription.update({
        where: { id: teacher.subscription.id },
        data: { status: targetStatus },
      });
    } else {
      await prisma.subscription.create({
        data: {
          userId: id,
          status: targetStatus,
        },
      });
    }

    const updatedTeacher = await prisma.user.findUnique({
      where: { id },
      include: { subscription: true },
    });

    return jsonSuccess(updatedTeacher);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "خطأ غير معروف";
    console.error("Toggle Teacher Active Error:", msg);
    return jsonError(msg, "SERVER_ERROR", 500);
  }
}

// DELETE: حذف المعلم
// إذا وجدت بيانات مرتبطة، يتم إنهاء الاشتراك وتعطيل الوصول لحماية بيانات الطلاب والمدفوعات
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const authResult = await requireAuth(["SUPER_ADMIN"]);
    if ("errorResponse" in authResult) return authResult.errorResponse;

    const { id } = await params;

    const teacher = await prisma.user.findFirst({
      where: { id, role: "TEACHER" },
      include: {
        subscription: true,
        _count: {
          select: {
            students: true,
            groups: true,
            sessions: true,
            assessments: true,
            payments: true,
          },
        },
      },
    });

    if (!teacher) {
      return jsonError("المعلم غير موجود", "NOT_FOUND", 404);
    }

    const counts = teacher._count;
    const hasData =
      counts.students > 0 ||
      counts.groups > 0 ||
      counts.sessions > 0 ||
      counts.assessments > 0 ||
      counts.payments > 0;

    // إذا كانت هناك بيانات مرتبطة → تعطيل الاشتراك (soft disable)
    if (hasData) {
      if (teacher.subscription) {
        await prisma.subscription.update({
          where: { id: teacher.subscription.id },
          data: { status: "EXPIRED" },
        });
      } else {
        await prisma.subscription.create({
          data: {
            userId: id,
            status: "EXPIRED",
          },
        });
      }

      const updated = await prisma.user.findUnique({
        where: { id },
        include: { subscription: true },
      });

      return jsonSuccess({
        ...updated,
        _softDeleted: true,
        message: `تم إيقاف اشتراك المعلم وتعطيل حسابه لحماية بيانات ${counts.students} طالب و${counts.groups} مجموعة مرتبطة به.`,
      });
    }

    // حذف فعلي إذا لم توجد بيانات مرتبطة
    if (teacher.subscription) {
      await prisma.subscription.delete({
        where: { id: teacher.subscription.id },
      });
    }
    await prisma.user.delete({ where: { id } });

    return jsonSuccess({ message: "تم حذف المعلم بنجاح" });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "خطأ غير معروف";
    console.error("Delete Teacher Error:", msg);
    return jsonError(msg, "SERVER_ERROR", 500);
  }
}
