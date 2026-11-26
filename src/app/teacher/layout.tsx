"use client";

import React, { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import PortalLayout, { NavItem } from "@/components/layout/PortalLayout";
import {
  Users,
  BookOpen,
  UsersRound,
  ClipboardCheck,
  FileText,
  Wallet,
  UserCog,
  Settings,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";

// قائمة التنقل الموحدة الخاصة ببوابة المعلم والمساعد
const TEACHER_NAV_ITEMS: NavItem[] = [
  { icon: Users, label: "إدارة الطلاب", to: "/teacher/dashboard" },
  { icon: BookOpen, label: "المواد", to: "/teacher/subjects" },
  { icon: UsersRound, label: "المجموعات", to: "/teacher/groups" },
  { icon: ClipboardCheck, label: "الحضور", to: "/teacher/attendance" },
  { icon: FileText, label: "التقييمات", to: "/teacher/assessments" },
  { icon: Wallet, label: "المالية", to: "/teacher/finance" },
  { icon: UserCog, label: "المساعدون", to: "/teacher/assistants" },
  { icon: Settings, label: "الإعدادات", to: "/teacher/settings" },
];

// المسارات المقيدة على المعلم فقط (لا يدخلها المساعد ولا تظهر في شريطه)
const TEACHER_ONLY_PATHS = [
  "/teacher/finance",
  "/teacher/assistants",
  "/teacher/settings",
];

export default function TeacherLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  const userRole = user?.role ? String(user.role).toUpperCase() : "";
  const isTeacher = userRole === "TEACHER";
  const isAssistant = userRole === "ASSISTANT";

  // فحص ما إذا كان المسار الحالي محظوراً على المساعد
  const isRestrictedForAssistant =
    isAssistant &&
    TEACHER_ONLY_PATHS.some((path) => pathname.startsWith(path));

  // إعادة توجيه المساعد فوراً إلى لوحة التحكم إذا حاول الوصول لصفحة مقيدة
  useEffect(() => {
    if (isRestrictedForAssistant) {
      router.replace("/teacher/dashboard");
    }
  }, [isRestrictedForAssistant, router]);

  // تصفية روابط الشريط الجانبي: المعلم يرى الكل، والمساعد يرى فقط المسموح له
  const navItems = TEACHER_NAV_ITEMS.filter(
    (item) => isTeacher || !TEACHER_ONLY_PATHS.includes(item.to),
  );

  return (
    <PortalLayout
      title="لوحة التحكم"
      subtitle="نظام المدرس"
      brand="منصة المعلم"
      navItems={navItems}
      lockOnSubscription={true}
      allowedRoles={["TEACHER", "ASSISTANT"]}
    >
      {isRestrictedForAssistant ? null : children}
    </PortalLayout>
  );
}
