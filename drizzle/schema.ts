import { sql } from "drizzle-orm";
import {
  char,
  datetime,
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  varchar,
  decimal,
  boolean,
  date,
  time,
  json,
  longtext,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/mysql-core";

/**
 * ============================================================================
 * منصة إدارة القوى العاملة - نموذج البيانات الشامل
 * ============================================================================
 * 
 * التقويم التشغيلي:
 * - المنطقة الزمنية: Asia/Riyadh
 * - بداية الأسبوع: الأحد
 * - نهاية الأسبوع: السبت
 * - بداية اليوم الوظيفي: 04:30:00 صباحاً
 * - نهاية اليوم الوظيفي: 04:29:59 صباح اليوم التالي، دون دقيقة مستثناة
 */

// ============================================================================
// 1. جداول إدارة المستخدمين والأدوار
// ============================================================================

export const users = mysqlTable(
  "users",
  {
    id: int("id").autoincrement().primaryKey(),
    openId: varchar("openId", { length: 64 }).notNull().unique(),
    name: text("name"),
    email: varchar("email", { length: 320 }),
    username: varchar("username", { length: 64 }).unique(),
    loginMethod: varchar("loginMethod", { length: 64 }),
    passwordHash: text("passwordHash"),
    sessionVersion: int("sessionVersion").notNull().default(0),
    role: mysqlEnum("role", [
      "admin",
      "hr_admin",
      "supervisor",
      "guard",
      "worker",
      "financial_reviewer",
      "finance",
      "accounting_head",
      "modifier",
    ])
      .default("worker")
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  },
  (table) => ({
    openIdIdx: index("openId_idx").on(table.openId),
    uniqueEmail: uniqueIndex("uq_users_email").on(table.email),
    roleIdx: index("role_idx").on(table.role),
  })
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ============================================================================
// 2. جداول البيانات الأساسية والمرجعية
// ============================================================================

/**
 * جدول الأقسام التشغيلية
 */
export const departments = mysqlTable(
  "departments",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    nameUr: varchar("nameUr", { length: 255 }),
    description: text("description"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    codeIdx: index("dept_code_idx").on(table.code),
  })
);

export type Department = typeof departments.$inferSelect;
export type InsertDepartment = typeof departments.$inferInsert;

// ============================================================================
// 1-ب. الهيكل التنظيمي: الفروع والمواقع (مركز البيانات الأساسية)
// فرع <->> موقع <->> قسم — علاقات متعددة لمتعدد (هجينة) بقرار صاحب المشروع
// ============================================================================

/** فرع/منشأة تابعة (تولان، الملقا، حديقة الوطن...) */
export const branches = mysqlTable(
  "branches",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    codeIdx: index("branch_code_idx").on(table.code),
  })
);

export type Branch = typeof branches.$inferSelect;
export type InsertBranch = typeof branches.$inferInsert;

// A cancelled closure retains its revision so stale edits cannot restore it.
export const centerEarlyClosures = mysqlTable("center_early_closures", {
  id: int("id").autoincrement().primaryKey(),
  workDate: date("work_date", { mode: "string" }).notNull(),
  centerId: int("center_id").notNull(),
  closureTime: time("closure_time"),
  revision: int("revision").notNull().default(1),
  updatedBy: int("updated_by").notNull(),
  updatedAt: datetime("updated_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, t => ({
  uniqueDate: uniqueIndex("uq_closure_date_center").on(t.workDate, t.centerId),
}));

/** موقع عمل داخل فرع أو مشترك بين عدة فروع (مثل: مطبخ رئيسي) */
export const locations = mysqlTable(
  "locations",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    codeIdx: index("location_code_idx").on(table.code),
  })
);

export type Location = typeof locations.$inferSelect;
export type InsertLocation = typeof locations.$inferInsert;

/** ربط الموقع بالفروع (موقع واحد قد يخدم أكثر من فرع) */
export const branchLocations = mysqlTable(
  "branch_locations",
  {
    id: int("id").autoincrement().primaryKey(),
    branchId: int("branchId")
      .notNull()
      .references(() => branches.id),
    locationId: int("locationId")
      .notNull()
      .references(() => locations.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    branchIdx: index("branch_loc_branch_idx").on(table.branchId),
    locationIdx: index("branch_loc_location_idx").on(table.locationId),
    uniquePair: uniqueIndex("branch_loc_unique").on(
      table.branchId,
      table.locationId
    ),
  })
);

export type BranchLocation = typeof branchLocations.$inferSelect;
export type InsertBranchLocation = typeof branchLocations.$inferInsert;

/** ربط القسم بالمواقع (نفس القسم قد يتكرر في أكثر من موقع) */
export const locationDepartments = mysqlTable(
  "location_departments",
  {
    id: int("id").autoincrement().primaryKey(),
    locationId: int("locationId")
      .notNull()
      .references(() => locations.id),
    departmentId: int("departmentId")
      .notNull()
      .references(() => departments.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    locationIdx: index("loc_dept_location_idx").on(table.locationId),
    departmentIdx: index("loc_dept_department_idx").on(table.departmentId),
    uniquePair: uniqueIndex("loc_dept_unique").on(
      table.locationId,
      table.departmentId
    ),
  })
);

export type LocationDepartment = typeof locationDepartments.$inferSelect;
export type InsertLocationDepartment = typeof locationDepartments.$inferInsert;

/**
 * جدول الوظائف والفئات
 */
export const jobTitles = mysqlTable(
  "job_titles",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    titleAr: varchar("titleAr", { length: 255 }).notNull(),
    titleEn: varchar("titleEn", { length: 255 }),
    titleUr: varchar("titleUr", { length: 255 }),
    departmentId: int("departmentId"),
    effectiveFrom: date("effectiveFrom").notNull(),
    effectiveTo: date("effectiveTo"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    codeIdx: index("job_code_idx").on(table.code),
    deptIdx: index("job_dept_idx").on(table.departmentId),
  })
);

export type JobTitle = typeof jobTitles.$inferSelect;
export type InsertJobTitle = typeof jobTitles.$inferInsert;

/**
 * جدول أنواع الأيام (إجازات، أيام رسمية، إلخ)
 */
export const dayTypes = mysqlTable(
  "day_types",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    nameUr: varchar("nameUr", { length: 255 }),
    description: text("description"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    codeIdx: index("daytype_code_idx").on(table.code),
  })
);

export type DayType = typeof dayTypes.$inferSelect;
export type InsertDayType = typeof dayTypes.$inferInsert;

/**
 * جدول أسباب الدوام الإضافي
 */
export const overtimeReasons = mysqlTable(
  "overtime_reasons",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    reasonAr: varchar("reasonAr", { length: 255 }).notNull(),
    reasonEn: varchar("reasonEn", { length: 255 }),
    reasonUr: varchar("reasonUr", { length: 255 }),
    description: text("description"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    codeIdx: index("overtime_reason_code_idx").on(table.code),
  })
);

export type OvertimeReason = typeof overtimeReasons.$inferSelect;
export type InsertOvertimeReason = typeof overtimeReasons.$inferInsert;

// ============================================================================
// 3. جداول العمال والموظفين
// ============================================================================

/**
 * جدول العمال - الكيان المركزي للنظام
 */
export const workers = mysqlTable(
  "workers",
  {
    id: int("id").autoincrement().primaryKey(),
    employeeId: varchar("employeeId", { length: 50 }).notNull().unique(),
    fingerprintId: varchar("fingerprintId", { length: 50 }).unique(),
    phoneNumber: varchar("phoneNumber", { length: 32 }),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    nameUr: varchar("nameUr", { length: 255 }),
    nationality: varchar("nationality", { length: 100 }),
    preferredLanguage: varchar("preferredLanguage", { length: 10 }).default("ar").notNull(),
    locationId: int("locationId").references(() => locations.id),
    userId: int("userId").unique().references(() => users.id),
    jobTitleId: int("jobTitleId").notNull(),
    departmentId: int("departmentId").notNull(),
    primarySupervisorId: int("primarySupervisorId"),
    hireDate: date("hireDate"),
    status: mysqlEnum("status", ["active", "inactive", "on_leave", "terminated"])
      .default("active")
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    employeeIdIdx: index("worker_employee_id_idx").on(table.employeeId),
    fingerprintIdx: index("worker_fingerprint_idx").on(table.fingerprintId),
    deptIdx: index("worker_dept_idx").on(table.departmentId),
    supervisorIdx: index("worker_supervisor_idx").on(table.primarySupervisorId),
  })
);

export type Worker = typeof workers.$inferSelect;
export type InsertWorker = typeof workers.$inferInsert;

export const workerInactivity = mysqlTable("worker_inactivity", {
  id: int("id").autoincrement().primaryKey(),
  workerId: int("worker_id").notNull().references(() => workers.id),
  stoppedOn: date("stopped_on", {mode:"string"}).notNull(),
  resumedOn: date("resumed_on", {mode:"string"}),
  stoppedBy: int("stopped_by").notNull(),
  resumedBy: int("resumed_by"),
  reason: varchar("reason", {length:1000}).notNull(),
  createdAt: datetime("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, t => ({ byDate: index("idx_inactivity_worker_dates").on(t.workerId,t.stoppedOn,t.resumedOn) }));

export const shiftPunchSync = mysqlTable("shift_punch_sync", {
  streamId: char("stream_id", { length: 36 }).primaryKey(),
  linkSet: json("link_set").$type<string[]>().notNull(),
  cursor: varchar("cursor_id", { length: 20 }).notNull(),
  revision: int("revision").notNull(),
  complete: boolean("complete").notNull(),
  checked: datetime("checked_utc", { fsp: 3 }).notNull(),
});

export const shiftPunchCache = mysqlTable("shift_punch_cache", {
  streamId: char("stream_id", { length: 36 }).notNull(),
  eventId: char("event_id", { length: 64 }).notNull(),
  workerId: int("worker_id").notNull(),
  linkKey: char("link_key", { length: 64 }).notNull(),
  eventUtc: char("event_utc", { length: 27 }).notNull(),
  eventType: varchar("event_type", { length: 16 })
    .$type<"check_in" | "check_out" | "break_out" | "break_in" | "overtime_in" | "overtime_out">().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.streamId, t.eventId] }),
  byWorker: index("idx_shift_punch_worker").on(t.streamId, t.workerId, t.eventUtc),
}));

export const workerBiometricLinks = mysqlTable(
  "worker_biometric_links",
  {
    id: char("id", { length: 36 }).primaryKey(),
    workerId: int("worker_id").notNull(),
    streamId: char("stream_id", { length: 36 }).notNull(),
    identityId: varchar("identity_id", { length: 20 }).notNull(),
    pin: varchar("device_user_id", { length: 128 }).notNull(),
    name: varchar("display_name", { length: 255 }),
    deviceName: varchar("device_name", { length: 255 }).notNull(),
    createdBy: int("created_by").notNull(),
    createdAtUtc: datetime("created_at_utc", { fsp: 6, mode: "string" }).notNull(),
    revokedBy: int("revoked_by"),
    revokedAtUtc: datetime("revoked_at_utc", { fsp: 6, mode: "string" }),
    activeWorkerId: int("active_worker_id").generatedAlwaysAs(
      sql`CASE WHEN revoked_at_utc IS NULL THEN worker_id END`,
      { mode: "virtual" },
    ),
    activeIdentityId: varchar("active_identity_id", { length: 20 }).generatedAlwaysAs(
      sql`CASE WHEN revoked_at_utc IS NULL THEN identity_id END`,
      { mode: "virtual" },
    ),
  },
  (table) => ({
    activeWorker: uniqueIndex("uq_worker_biometric_active_worker").on(table.activeWorkerId),
    activeIdentity: uniqueIndex("uq_worker_biometric_active_identity").on(table.streamId, table.activeIdentityId),
    workerHistory: index("idx_worker_biometric_history").on(table.workerId, table.createdAtUtc),
  }),
);

/** Private display thumbnails. Never include them in the general worker DTO. */
export const workerProfilePhotos = mysqlTable("worker_profile_photos", {
  workerId: int("worker_id").primaryKey().references(() => workers.id, { onDelete: "cascade" }),
  employeeId: varchar("employee_id", { length: 50 }).notNull(),
  sourcePin: varchar("source_pin", { length: 128 }).notNull(),
  sourceLinkId: char("source_link_id", { length: 36 }),
  sourceSha256: char("source_sha256", { length: 64 }).notNull(),
  jpegBase64: text("jpeg_base64").notNull(),
  importedAt: timestamp("imported_at").defaultNow().notNull(),
}, table => ({
  uniquePin: uniqueIndex("uq_worker_photo_pin").on(table.sourcePin),
  uniquePhoto: uniqueIndex("uq_worker_photo_sha").on(table.sourceSha256),
}));

/** Identity documents are isolated from worker DTOs and supervisor-facing queries. */
export const workerPrivateIdentifiers = mysqlTable("worker_private_identifiers", {
  workerId: int("workerId").primaryKey().references(() => workers.id),
  nationalId: varchar("nationalId", { length: 20 }).notNull().unique(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

/**
 * جدول بيانات الأجر للعامل
 * يحفظ نسخة تاريخية من الرواتب لكل عامل
 */
export const workerSalaries = mysqlTable(
  "worker_salaries",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    baseSalary: decimal("baseSalary", { precision: 12, scale: 2 }).notNull(),
    totalSalary: decimal("totalSalary", { precision: 12, scale: 2 }).notNull(),
    effectiveFrom: date("effectiveFrom").notNull(),
    effectiveTo: date("effectiveTo"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    createdBy: int("createdBy"),
  },
  (table) => ({
    workerIdx: index("salary_worker_idx").on(table.workerId),
    effectiveIdx: index("salary_effective_idx").on(table.effectiveFrom),
  })
);

export type WorkerSalary = typeof workerSalaries.$inferSelect;
export type InsertWorkerSalary = typeof workerSalaries.$inferInsert;

/**
 * جدول إعدادات الدوام للعامل
 */
export const workerScheduleSettings = mysqlTable(
  "worker_schedule_settings",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull().unique(),
    requiredHoursPerDay: decimal("requiredHoursPerDay", {
      precision: 5,
      scale: 2,
    }).notNull(),
    hoursIncludeBreak: boolean("hours_include_break").default(false).notNull(),
    breakMinutes: int("break_minutes"),
    standardMonthlyHours: decimal("standardMonthlyHours", {
      precision: 7,
      scale: 2,
    }).notNull(),
    maxDailyHours: decimal("maxDailyHours", { precision: 5, scale: 2 }).notNull(),
    allowedShifts: json("allowedShifts"),
    // --- بطاقة الدوام (WORKER_CARD_SPEC §3) ---
    branch: varchar("branch", { length: 50 }),
    weeklyRestDay: int("weeklyRestDay"), // 0=الأحد .. 6=السبت
    patternType: mysqlEnum("patternType", ["single", "split"]).default("single"),
    p1Start: time("p1Start"),
    p1End: time("p1End"),
    p2Start: time("p2Start"),
    p2End: time("p2End"),
    /** استثناءات الأيام: { "4": {p1Start,p1End,p2Start?,p2End?}, "5": {...} } — المفتاح 0-6 */
    dayOverrides: json("dayOverrides"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerIdx: index("schedule_settings_worker_idx").on(table.workerId),
  })
);

export type WorkerScheduleSettings = typeof workerScheduleSettings.$inferSelect;
export type InsertWorkerScheduleSettings = typeof workerScheduleSettings.$inferInsert;

/**
 * جدول العلاقات الإدارية بين المشرفين والعمال
 */
export const supervisorAssignments = mysqlTable(
  "supervisor_assignments",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    supervisorId: int("supervisorId").notNull(),
    assignmentType: mysqlEnum("assignmentType", [
      "primary",
      "secondary",
      "temporary",
    ])
      .default("primary")
      .notNull(),
    effectiveFrom: date("effectiveFrom").notNull(),
    effectiveTo: date("effectiveTo"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    workerIdx: index("supervisor_assign_worker_idx").on(table.workerId),
    supervisorIdx: index("supervisor_assign_supervisor_idx").on(
      table.supervisorId
    ),
  })
);

export type SupervisorAssignment = typeof supervisorAssignments.$inferSelect;
export type InsertSupervisorAssignment = typeof supervisorAssignments.$inferInsert;

// ============================================================================
// 4. جداول التقويم والجداول الزمنية
// ============================================================================

/**
 * جدول التقويم الشخصي للعامل (إجازات، أيام رسمية، إلخ)
 */
export const workerCalendar = mysqlTable(
  "worker_calendar",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    date: date("date").notNull(),
    dayTypeId: int("dayTypeId").notNull(),
    reason: text("reason"),
    requestId: int("requestId"),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    workerDateIdx: index("calendar_worker_date_idx").on(
      table.workerId,
      table.date
    ),
    dayTypeIdx: index("calendar_daytype_idx").on(table.dayTypeId),
  })
);

export type WorkerCalendar = typeof workerCalendar.$inferSelect;
export type InsertWorkerCalendar = typeof workerCalendar.$inferInsert;

/**
 * جدول الجداول الأسبوعية
 */
export const schedules = mysqlTable(
  "schedules",
  {
    id: int("id").autoincrement().primaryKey(),
    scheduleCode: varchar("scheduleCode", { length: 100 }).notNull().unique(),
    departmentId: int("departmentId").notNull(),
    weekStartDate: date("weekStartDate").notNull(),
    weekEndDate: date("weekEndDate").notNull(),
    status: mysqlEnum("status", [
      "draft",
      "published",
      "locked",
      "archived",
    ])
      .default("draft")
      .notNull(),
    createdBy: int("createdBy").notNull(),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    scheduleCodeIdx: index("schedule_code_idx").on(table.scheduleCode),
    deptIdx: index("schedule_dept_idx").on(table.departmentId),
    weekIdx: index("schedule_week_idx").on(table.weekStartDate),
  })
);

export type Schedule = typeof schedules.$inferSelect;
export type InsertSchedule = typeof schedules.$inferInsert;

/**
 * جدول الورديات (الحجوزات الزمنية للعمال)
 */
export const shifts = mysqlTable(
  "shifts",
  {
    id: int("id").autoincrement().primaryKey(),
    scheduleId: int("scheduleId").notNull(),
    workerId: int("workerId").notNull(),
    shiftDate: date("shiftDate").notNull(),
    startTime: time("startTime").notNull(),
    endTime: time("endTime").notNull(),
    plannedHours: decimal("plannedHours", { precision: 5, scale: 2 }).notNull(),
    shiftType: mysqlEnum("shiftType", [
      "morning",
      "afternoon",
      "evening",
      "night",
      "custom",
    ])
      .default("custom")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    scheduleIdx: index("shift_schedule_idx").on(table.scheduleId),
    workerIdx: index("shift_worker_idx").on(table.workerId),
    dateIdx: index("shift_date_idx").on(table.shiftDate),
  })
);

export type Shift = typeof shifts.$inferSelect;
export type InsertShift = typeof shifts.$inferInsert;

// ============================================================================
// 5. جداول الحضور والانصراف
// ============================================================================

/**
 * جدول تسجيل الحضور والانصراف
 * يتم التعامل معه كسجل غير قابل للحذف
 */
export const attendance = mysqlTable(
  "attendance",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    attendanceDate: date("attendanceDate").notNull(),
    checkInTime: timestamp("checkInTime"),
    checkOutTime: timestamp("checkOutTime"),
    actualHours: decimal("actualHours", { precision: 5, scale: 2 }),
    status: mysqlEnum("status", [
      "present",
      "absent",
      "late",
      "early_leave",
      "overtime",
      "excused",
    ])
      .default("present")
      .notNull(),
    notes: text("notes"),
    recordedBy: int("recordedBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerDateIdx: index("attendance_worker_date_idx").on(
      table.workerId,
      table.attendanceDate
    ),
    statusIdx: index("attendance_status_idx").on(table.status),
  })
);

export type Attendance = typeof attendance.$inferSelect;
export type InsertAttendance = typeof attendance.$inferInsert;

/**
 * جدول تصحيحات الحضور
 */
export const attendanceCorrections = mysqlTable(
  "attendance_corrections",
  {
    id: int("id").autoincrement().primaryKey(),
    attendanceId: int("attendanceId").notNull(),
    originalCheckIn: timestamp("originalCheckIn"),
    originalCheckOut: timestamp("originalCheckOut"),
    correctedCheckIn: timestamp("correctedCheckIn"),
    correctedCheckOut: timestamp("correctedCheckOut"),
    reason: text("reason").notNull(),
    correctedBy: int("correctedBy").notNull(),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    attendanceIdx: index("correction_attendance_idx").on(table.attendanceId),
  })
);

export type AttendanceCorrection = typeof attendanceCorrections.$inferSelect;
export type InsertAttendanceCorrection = typeof attendanceCorrections.$inferInsert;

// ============================================================================
// 6. جداول التقييم
// ============================================================================

/**
 * جدول نماذج التقييم
 */
export const evaluationTemplates = mysqlTable(
  "evaluation_templates",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    nameUr: varchar("nameUr", { length: 255 }),
    departmentId: int("departmentId"),
    evaluationType: mysqlEnum("evaluationType", [
      "daily",
      "weekly",
      "monthly",
    ])
      .notNull(),
    criteria: json("criteria").notNull(),
    version: int("version").default(1).notNull(),
    effectiveFrom: date("effectiveFrom").notNull(),
    effectiveTo: date("effectiveTo"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    codeIdx: index("eval_template_code_idx").on(table.code),
    deptIdx: index("eval_template_dept_idx").on(table.departmentId),
  })
);

export type EvaluationTemplate = typeof evaluationTemplates.$inferSelect;
export type InsertEvaluationTemplate = typeof evaluationTemplates.$inferInsert;

/**
 * جدول التقييمات
 */
export const evaluations = mysqlTable(
  "evaluations",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    templateId: int("templateId").notNull(),
    evaluationDate: date("evaluationDate").notNull(),
    evaluationType: mysqlEnum("evaluationType", [
      "daily",
      "weekly",
      "monthly",
    ])
      .notNull(),
    scores: json("scores").notNull(),
    totalScore: decimal("totalScore", { precision: 5, scale: 2 }).notNull(),
    notes: text("notes"),
    evaluatedBy: int("evaluatedBy").notNull(),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    status: mysqlEnum("status", [
      "draft",
      "submitted",
      "approved",
      "rejected",
    ])
      .default("draft")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerIdx: index("evaluation_worker_idx").on(table.workerId),
    templateIdx: index("evaluation_template_idx").on(table.templateId),
    dateIdx: index("evaluation_date_idx").on(table.evaluationDate),
  })
);

export type Evaluation = typeof evaluations.$inferSelect;
export type InsertEvaluation = typeof evaluations.$inferInsert;

// ============================================================================
// 7. جداول الحوافز والمكافآت
// ============================================================================

/**
 * جدول فئات الحوافز
 */
export const incentiveCategories = mysqlTable(
  "incentive_categories",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 255 }).notNull(),
    nameEn: varchar("nameEn", { length: 255 }),
    nameUr: varchar("nameUr", { length: 255 }),
    departmentId: int("departmentId"),
    description: text("description"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    codeIdx: index("incentive_cat_code_idx").on(table.code),
    deptIdx: index("incentive_cat_dept_idx").on(table.departmentId),
  })
);

export type IncentiveCategory = typeof incentiveCategories.$inferSelect;
export type InsertIncentiveCategory = typeof incentiveCategories.$inferInsert;

/**
 * جدول قواعد الحوافز (شرائح، نسب، معادلات)
 * يحفظ نسخة تاريخية من القواعد
 */
export const incentiveRules = mysqlTable(
  "incentive_rules",
  {
    id: int("id").autoincrement().primaryKey(),
    categoryId: int("categoryId").notNull(),
    ruleCode: varchar("ruleCode", { length: 100 }).notNull(),
    ruleDefinition: json("ruleDefinition").notNull(),
    version: int("version").default(1).notNull(),
    effectiveFrom: date("effectiveFrom").notNull(),
    effectiveTo: date("effectiveTo"),
    createdBy: int("createdBy").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    categoryIdx: index("rule_category_idx").on(table.categoryId),
    ruleCodeIdx: index("rule_code_idx").on(table.ruleCode),
  })
);

export type IncentiveRule = typeof incentiveRules.$inferSelect;
export type InsertIncentiveRule = typeof incentiveRules.$inferInsert;

/**
 * جدول الحوافز المحسوبة
 */
export const incentives = mysqlTable(
  "incentives",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    categoryId: int("categoryId").notNull(),
    periodStart: date("periodStart").notNull(),
    periodEnd: date("periodEnd").notNull(),
    baseAmount: decimal("baseAmount", { precision: 12, scale: 2 }).notNull(),
    bonusAmount: decimal("bonusAmount", { precision: 12, scale: 2 }).default("0"),
    deductionAmount: decimal("deductionAmount", { precision: 12, scale: 2 }).default("0"),
    totalAmount: decimal("totalAmount", { precision: 12, scale: 2 }).notNull(),
    calculationDetails: json("calculationDetails"),
    calculatedBy: int("calculatedBy").notNull(),
    calculatedAt: timestamp("calculatedAt").notNull(),
    status: mysqlEnum("status", [
      "calculated",
      "approved",
      "rejected",
      "paid",
    ])
      .default("calculated")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerIdx: index("incentive_worker_idx").on(table.workerId),
    categoryIdx: index("incentive_category_idx").on(table.categoryId),
    periodIdx: index("incentive_period_idx").on(table.periodStart),
  })
);

export type Incentive = typeof incentives.$inferSelect;
export type InsertIncentive = typeof incentives.$inferInsert;

/**
 * جدول الدوام الإضافي
 */
export const overtimes = mysqlTable(
  "overtimes",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    overtimeKind: mysqlEnum("overtimeKind", ["planned", "actual"]).default("actual").notNull(),
    assignmentId: int("assignmentId"),
    attendanceId: int("attendanceId"),
    requestedBy: int("requestedBy"),
    requestedStartTime: time("requestedStartTime"),
    requestedEndTime: time("requestedEndTime"),
    originalEndTime: time("originalEndTime"),
    reasonText: text("reasonText"),
    reviewStatus: mysqlEnum("reviewStatus", ["pending", "approved", "rejected"]).default("pending").notNull(),
    reviewedBy: int("reviewedBy"),
    reviewedAt: timestamp("reviewedAt"),
    reviewNote: text("reviewNote"),
    decisionNote: text("decisionNote"),
    overtimeDate: date("overtimeDate").notNull(),
    hours: decimal("hours", { precision: 5, scale: 2 }).notNull(),
    reasonId: int("reasonId").notNull(),
    hourlyRate: decimal("hourlyRate", { precision: 10, scale: 2 }).notNull(),
    totalAmount: decimal("totalAmount", { precision: 12, scale: 2 }).notNull(),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    status: mysqlEnum("status", [
      "pending",
      "approved",
      "rejected",
      "paid",
    ])
      .default("pending")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    workerIdx: index("overtime_worker_idx").on(table.workerId),
    dateIdx: index("overtime_date_idx").on(table.overtimeDate),
  })
);

export type Overtime = typeof overtimes.$inferSelect;
export type InsertOvertime = typeof overtimes.$inferInsert;

// ============================================================================
// 8. جداول الاعتمادات والصرف
// ============================================================================

/**
 * جدول كشوف المستحقات الشهرية
 */
export const payrollSheets = mysqlTable(
  "payroll_sheets",
  {
    id: int("id").autoincrement().primaryKey(),
    payrollCode: varchar("payrollCode", { length: 100 }).notNull().unique(),
    periodStart: date("periodStart").notNull(),
    periodEnd: date("periodEnd").notNull(),
    departmentId: int("departmentId"),
    totalWorkers: int("totalWorkers").notNull(),
    totalAmount: decimal("totalAmount", { precision: 15, scale: 2 }).notNull(),
    status: mysqlEnum("status", [
      "draft",
      "hr_approved",
      "financial_reviewed",
      "accounting_approved",
      "paid",
      "archived",
    ])
      .default("draft")
      .notNull(),
    hrApprovedBy: int("hrApprovedBy"),
    hrApprovedAt: timestamp("hrApprovedAt"),
    financialReviewedBy: int("financialReviewedBy"),
    financialReviewedAt: timestamp("financialReviewedAt"),
    accountingApprovedBy: int("accountingApprovedBy"),
    accountingApprovedAt: timestamp("accountingApprovedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    payrollCodeIdx: index("payroll_code_idx").on(table.payrollCode),
    periodIdx: index("payroll_period_idx").on(table.periodStart),
  })
);

export type PayrollSheet = typeof payrollSheets.$inferSelect;
export type InsertPayrollSheet = typeof payrollSheets.$inferInsert;

/**
 * جدول تفاصيل المستحقات لكل عامل
 */
export const payrollDetails = mysqlTable(
  "payroll_details",
  {
    id: int("id").autoincrement().primaryKey(),
    payrollSheetId: int("payrollSheetId").notNull(),
    workerId: int("workerId").notNull(),
    baseSalary: decimal("baseSalary", { precision: 12, scale: 2 }).notNull(),
    incentives: decimal("incentives", { precision: 12, scale: 2 }).default("0"),
    overtimeAmount: decimal("overtimeAmount", { precision: 12, scale: 2 }).default("0"),
    deductions: decimal("deductions", { precision: 12, scale: 2 }).default("0"),
    totalAmount: decimal("totalAmount", { precision: 12, scale: 2 }).notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    payrollIdx: index("payroll_detail_payroll_idx").on(table.payrollSheetId),
    workerIdx: index("payroll_detail_worker_idx").on(table.workerId),
  })
);

export type PayrollDetail = typeof payrollDetails.$inferSelect;
export type InsertPayrollDetail = typeof payrollDetails.$inferInsert;

// ============================================================================
// 9. جداول الطلبات والتبريرات
// ============================================================================

/**
 * جدول الطلبات (إجازات، تبريرات، إلخ)
 */
export const requests = mysqlTable(
  "requests",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId").notNull(),
    requestType: mysqlEnum("requestType", [
      "leave",
      "justification",
      "correction",
      "exception",
    ])
      .notNull(),
    requestDate: date("requestDate").notNull(),
    leaveKind: mysqlEnum("leaveKind", ["sick", "annual", "emergency", "permission"]),
    leaveScope: mysqlEnum("leave_scope", ["day", "period", "interval"]).default("day").notNull(),
    assignmentId: int("assignment_id"),
    startDate: date("startDate"),
    endDate: date("endDate"),
    startTime: varchar("startTime", { length: 5 }),
    endTime: varchar("endTime", { length: 5 }),
    permissionMode: mysqlEnum("permissionMode", ["excused", "make_up", "departure"]),
    decisionNote: text("decisionNote"),
    cancelledBy: int("cancelledBy"),
    cancelledAt: timestamp("cancelledAt"),
    reason: text("reason").notNull(),
    attachments: json("attachments"),
    status: mysqlEnum("status", [
      "pending",
      "approved",
      "rejected",
      "cancelled",
    ])
      .default("pending")
      .notNull(),
    submittedBy: int("submittedBy").notNull(),
    approvedBy: int("approvedBy"),
    approvedAt: timestamp("approvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerIdx: index("request_worker_idx").on(table.workerId),
    typeIdx: index("request_type_idx").on(table.requestType),
  })
);

export type Request = typeof requests.$inferSelect;
export type InsertRequest = typeof requests.$inferInsert;

// ============================================================================
// 10. جداول الإشعارات والمهام الدورية
// ============================================================================

/**
 * جدول الإشعارات
 */
export const notifications = mysqlTable(
  "notifications",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    type: mysqlEnum("type", [
      "info",
      "warning",
      "error",
      "success",
    ])
      .default("info")
      .notNull(),
    actionUrl: varchar("actionUrl", { length: 500 }),
    isRead: boolean("isRead").default(false).notNull(),
    readAt: timestamp("readAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    userIdx: index("notification_user_idx").on(table.userId),
    readIdx: index("notification_read_idx").on(table.isRead),
  })
);

export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = typeof notifications.$inferInsert;

/**
 * جدول سجل العمليات والتدقيق
 * سجل غير قابل للحذف لكل تعديل في النظام
 */
export const auditLogs = mysqlTable(
  "audit_logs",
  {
    id: int("id").autoincrement().primaryKey(),
    entityType: varchar("entityType", { length: 100 }).notNull(),
    entityId: int("entityId").notNull(),
    action: mysqlEnum("action", [
      "create",
      "update",
      "delete",
      "approve",
      "reject",
    ])
      .notNull(),
    oldValues: json("oldValues"),
    newValues: json("newValues"),
    reason: text("reason"),
    referenceDocument: varchar("referenceDocument", { length: 500 }),
    performedBy: int("performedBy").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => ({
    entityIdx: index("audit_entity_idx").on(table.entityType),
    userIdx: index("audit_user_idx").on(table.performedBy),
    dateIdx: index("audit_date_idx").on(table.createdAt),
  })
);

export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = typeof auditLogs.$inferInsert;

// ============================================================================
// 11. جداول الترجمة والتعدد اللغوي
// ============================================================================

/**
 * جدول الترجمات المخزنة
 * يحفظ ترجمات جميع الحقول القابلة للترجمة
 */
export const translations = mysqlTable(
  "translations",
  {
    id: int("id").autoincrement().primaryKey(),
    entityType: varchar("entityType", { length: 100 }).notNull(),
    entityId: int("entityId").notNull(),
    fieldName: varchar("fieldName", { length: 100 }).notNull(),
    language: mysqlEnum("language", ["ar", "en", "ur"]).notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    entityIdx: index("translation_entity_idx").on(table.entityType),
    languageIdx: index("translation_language_idx").on(table.language),
  })
);

export type Translation = typeof translations.$inferSelect;
export type InsertTranslation = typeof translations.$inferInsert;

// ============================================================================
// 12. جداول الإعدادات والتكوين
// ============================================================================

/**
 * جدول الإعدادات العامة للنظام
 */
export const systemSettings = mysqlTable(
  "system_settings",
  {
    id: int("id").autoincrement().primaryKey(),
    settingKey: varchar("settingKey", { length: 100 }).notNull().unique(),
    settingValue: longtext("settingValue").notNull(),
    description: text("description"),
    dataType: mysqlEnum("dataType", [
      "string",
      "number",
      "boolean",
      "json",
    ])
      .default("string")
      .notNull(),
    updatedBy: int("updatedBy"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    keyIdx: index("setting_key_idx").on(table.settingKey),
  })
);

export type SystemSetting = typeof systemSettings.$inferSelect;
export type InsertSystemSetting = typeof systemSettings.$inferInsert;

/**
 * جدول فترات العمل (للإقفال اليومي والأسبوعي والشهري)
 */
export const operatingPeriods = mysqlTable(
  "operating_periods",
  {
    id: int("id").autoincrement().primaryKey(),
    periodType: mysqlEnum("periodType", ["daily", "weekly", "monthly"])
      .notNull(),
    periodDate: date("periodDate").notNull(),
    isLocked: boolean("isLocked").default(false).notNull(),
    lockedAt: timestamp("lockedAt"),
    lockedBy: int("lockedBy"),
    reopenedAt: timestamp("reopenedAt"),
    reopenedBy: int("reopenedBy"),
    reopenReason: text("reopenReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    periodIdx: index("period_date_idx").on(table.periodDate),
    typeIdx: index("period_type_idx").on(table.periodType),
  })
);

export type OperatingPeriod = typeof operatingPeriods.$inferSelect;
export type InsertOperatingPeriod = typeof operatingPeriods.$inferInsert;

// ============================================================================
// 4-ب. نموذج بيانات الجداول المعتمد (S1) — يحل تدريجيًا محل schedules/shifts
// المرجع: doc/schedule/SCHEDULE_SYSTEM.md — التوقيت: Asia/Riyadh، الأسبوع أحد-سبت
// ============================================================================

/**
 * فترة الجدول: أسبوعية أو من تاريخ إلى تاريخ بأي عدد أيام.
 * انتقالات الحالة المسموحة:
 * draft -> published -> locked -> archived
 * draft -> cancelled ، published -> cancelled (بسبب)
 * locked -> published (إعادة فتح بسبب، تُسجل في auditLogs)
 */
export const schedulePeriods = mysqlTable(
  "schedule_periods",
  {
    id: int("id").autoincrement().primaryKey(),
    name: varchar("name", { length: 200 }).notNull(),
    startDate: date("startDate").notNull(),
    endDate: date("endDate").notNull(),
    status: mysqlEnum("status", [
      "draft",
      "published",
      "locked",
      "cancelled",
      "archived",
    ])
      .default("draft")
      .notNull(),
    createdBy: int("createdBy")
      .notNull()
      .references(() => users.id),
    publishedBy: int("publishedBy").references(() => users.id),
    publishedAt: timestamp("publishedAt"),
    lockedBy: int("lockedBy").references(() => users.id),
    lockedAt: timestamp("lockedAt"),
    cancelledBy: int("cancelledBy").references(() => users.id),
    cancelledAt: timestamp("cancelledAt"),
    cancelReason: text("cancelReason"),
    reopenedBy: int("reopenedBy").references(() => users.id),
    reopenedAt: timestamp("reopenedAt"),
    reopenReason: text("reopenReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    startIdx: index("sched_period_start_idx").on(table.startDate),
    statusIdx: index("sched_period_status_idx").on(table.status),
    uniqueRange: uniqueIndex("sched_period_range_uq").on(
      table.startDate,
      table.endDate,
      table.name
    ),
  })
);

export type SchedulePeriod = typeof schedulePeriods.$inferSelect;
export type InsertSchedulePeriod = typeof schedulePeriods.$inferInsert;

/** Pilot WhatsApp delivery state. One locked row per worker and week. */
export const whatsappTrialScheduleState = mysqlTable("whatsapp_trial_schedule_state", {
  periodId: int("period_id").notNull().references(() => schedulePeriods.id, { onDelete: "cascade" }),
  workerId: int("worker_id").notNull().references(() => workers.id, { onDelete: "cascade" }),
  snapshot: json("snapshot").$type<string[] | null>(),
  pendingSnapshot: json("pending_snapshot").$type<string[] | null>(),
  state: mysqlEnum("state", ["idle", "sending", "needs_review"]).notNull().default("idle"),
  claimId: varchar("claim_id", { length: 36 }),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, (table) => ({ pk: primaryKey({ columns: [table.periodId, table.workerId] }) }));

/** One row for every actual template request; status callbacks may arrive out of order. */
export const whatsappDeliveryMessages = mysqlTable("whatsapp_delivery_messages", {
  id: int("id").autoincrement().primaryKey(),
  periodId: int("period_id").notNull(),
  workerId: int("worker_id").notNull(),
  kind: mysqlEnum("kind", ["weekly", "update"]).notNull(),
  workDate: date("work_date"),
  phoneEnding: varchar("phone_ending", { length: 4 }).notNull(),
  messageId: varchar("message_id", { length: 255 }).unique(),
  state: mysqlEnum("state", ["pending", "sent", "failed", "unknown"]).notNull().default("pending"),
  errorCode: varchar("error_code", { length: 40 }),
  errorSummary: varchar("error_summary", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  acceptedAt: timestamp("accepted_at"),
}, (table) => ({ periodIdx: index("wa_delivery_period_idx").on(table.periodId), workerIdx: index("wa_delivery_worker_idx").on(table.workerId), createdIdx: index("wa_delivery_created_idx").on(table.createdAt) }));

/** Events are retained independently so an early Meta callback is not lost. */
export const whatsappDeliveryEvents = mysqlTable("whatsapp_delivery_events", {
  eventKey: varchar("event_key", { length: 64 }).primaryKey(),
  messageId: varchar("message_id", { length: 255 }).notNull(),
  status: mysqlEnum("status", ["sent", "delivered", "read", "failed", "acknowledged"]).notNull(),
  occurredAt: timestamp("occurred_at").notNull(),
  errorCode: varchar("error_code", { length: 40 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({ messageIdx: index("wa_event_message_idx").on(table.messageId) }));

/** Destinations are snapshotted when the message is sent, including multi-site workers. */
export const whatsappDeliveryDestinations = mysqlTable('whatsapp_delivery_destinations', {
  id:int('id').autoincrement().primaryKey(), deliveryId:int('delivery_id').notNull(),
  branchId:int('branch_id'), locationId:int('location_id'), departmentId:int('department_id'), supervisorId:int('supervisor_id'),
}, t=>({deliveryIdx:index('wa_destination_delivery_idx').on(t.deliveryId)}));

/**
 * تعريف الوردية (قالب قابل لإعادة الاستخدام) — منفصل عن التكليف.
 * الوردية العابرة لمنتصف الليل: crossesMidnight=true وتُنسب ليوم بدايتها.
 */
export const shiftTemplates = mysqlTable(
  "shift_templates",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    nameAr: varchar("nameAr", { length: 200 }).notNull(),
    nameEn: varchar("nameEn", { length: 200 }).notNull(),
    startTime: time("startTime").notNull(),
    endTime: time("endTime").notNull(),
    crossesMidnight: boolean("crossesMidnight").default(false).notNull(),
    durationMinutes: int("durationMinutes").notNull(),
    breakMinutes: int("breakMinutes").default(0).notNull(),
    departmentId: int("departmentId").references(() => departments.id),
    isActive: boolean("isActive").default(true).notNull(),
    effectiveFrom: date("effectiveFrom"),
    effectiveTo: date("effectiveTo"),
    createdBy: int("createdBy")
      .notNull()
      .references(() => users.id),
    updatedBy: int("updatedBy").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    activeIdx: index("shift_tpl_active_idx").on(table.isActive),
    deptIdx: index("shift_tpl_dept_idx").on(table.departmentId),
  })
);

export type ShiftTemplate = typeof shiftTemplates.$inferSelect;
export type InsertShiftTemplate = typeof shiftTemplates.$inferInsert;

/**
 * التكليف/الحجز: إسناد عامل إلى وردية في تاريخ عمل ضمن فترة، مع مشرف مسؤول.
 * انتقالات الحالة: planned -> confirmed -> completed
 * planned/confirmed -> cancelled (بسبب) ، planned/confirmed -> transferred (نقل، يشير transferredToId للتكليف الجديد)
 * قيد التفرد يمنع تكليف العامل مرتين بنفس البداية في نفس اليوم؛ فحص التعارض الزمني الكامل في طبقة الخدمة.
 */
export const shiftAssignments = mysqlTable(
  "shift_assignments",
  {
    id: int("id").autoincrement().primaryKey(),
    periodId: int("periodId")
      .notNull()
      .references(() => schedulePeriods.id),
    workerId: int("workerId")
      .notNull()
      .references(() => workers.id),
    shiftTemplateId: int("shiftTemplateId")
      .notNull()
      .references(() => shiftTemplates.id),
    supervisorId: int("supervisorId")
      .notNull()
      .references(() => users.id),
    costCenterId: int("costCenterId").references(() => branches.id),
    locationId: int("locationId").references(() => locations.id),
    departmentId: int("departmentId").references(() => departments.id),
    jobTitleId: int("jobTitleId").references(() => jobTitles.id),
    workDate: date("workDate").notNull(),
    startTime: time("startTime").notNull(),
    endTime: time("endTime").notNull(),
    crossesMidnight: boolean("crossesMidnight").default(false).notNull(),
    plannedMinutes: int("plannedMinutes").notNull(),
    breakMinutes: int("breakMinutes").default(0).notNull(),
    status: mysqlEnum("status", [
      "planned",
      "confirmed",
      "completed",
      "cancelled",
      "transferred",
    ])
      .default("planned")
      .notNull(),
    cancelReason: text("cancelReason"),
    transferredToId: int("transferredToId"),
    createdBy: int("createdBy")
      .notNull()
      .references(() => users.id),
    updatedBy: int("updatedBy").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    periodIdx: index("assign_period_idx").on(table.periodId),
    workerDateIdx: index("assign_worker_date_idx").on(
      table.workerId,
      table.workDate
    ),
    supervisorIdx: index("assign_supervisor_idx").on(table.supervisorId),
    statusIdx: index("assign_status_idx").on(table.status),
    uniqueSlot: uniqueIndex("assign_worker_slot_uq").on(
      table.workerId,
      table.workDate,
      table.startTime
    ),
  })
);

export type ShiftAssignment = typeof shiftAssignments.$inferSelect;
export type InsertShiftAssignment = typeof shiftAssignments.$inferInsert;

/**
 * رصيد الوقت للعامل ضمن فترة: مطلوب/مجدول/منفذ/متبقٍ بالدقائق.
 * يُعاد حسابه من التكليفات والحضور؛ صف واحد لكل (عامل، فترة).
 */
export const timeBalances = mysqlTable(
  "time_balances",
  {
    id: int("id").autoincrement().primaryKey(),
    workerId: int("workerId")
      .notNull()
      .references(() => workers.id),
    periodId: int("periodId")
      .notNull()
      .references(() => schedulePeriods.id),
    requiredMinutes: int("requiredMinutes").default(0).notNull(),
    scheduledMinutes: int("scheduledMinutes").default(0).notNull(),
    executedMinutes: int("executedMinutes").default(0).notNull(),
    remainingMinutes: int("remainingMinutes").default(0).notNull(),
    lastRecalculatedAt: timestamp("lastRecalculatedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    workerIdx: index("balance_worker_idx").on(table.workerId),
    uniqueWorkerPeriod: uniqueIndex("balance_worker_period_uq").on(
      table.workerId,
      table.periodId
    ),
  })
);

export type TimeBalance = typeof timeBalances.$inferSelect;
export type InsertTimeBalance = typeof timeBalances.$inferInsert;

/**
 * استثناءات الجدول: طلب تمديد أو استثناء من قاعدة (حد يومي، إجازة...) على تكليف.
 * الحالات: pending -> approved | rejected ، pending -> cancelled من مقدم الطلب.
 */
export const scheduleExceptions = mysqlTable(
  "schedule_exceptions",
  {
    id: int("id").autoincrement().primaryKey(),
    assignmentId: int("assignmentId")
      .notNull()
      .references(() => shiftAssignments.id),
    exceptionType: mysqlEnum("exceptionType", [
      "extension",
      "max_daily_override",
      "leave_override",
      "rest_day_override",
      "other",
    ]).notNull(),
    status: mysqlEnum("status", [
      "pending",
      "approved",
      "rejected",
      "cancelled",
    ])
      .default("pending")
      .notNull(),
    reason: text("reason").notNull(),
    requestedBy: int("requestedBy")
      .notNull()
      .references(() => users.id),
    decidedBy: int("decidedBy").references(() => users.id),
    decidedAt: timestamp("decidedAt"),
    decisionNote: text("decisionNote"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => ({
    assignmentIdx: index("exception_assignment_idx").on(table.assignmentId),
    statusIdx: index("exception_status_idx").on(table.status),
  })
);

export type ScheduleException = typeof scheduleExceptions.$inferSelect;
export type InsertScheduleException = typeof scheduleExceptions.$inferInsert;

// ============================================
// Local Authentication & RBAC System
// ============================================

/**
 * Sessions table for server-side session management
 */
export const sessions = mysqlTable("sessions", {
  id: varchar("id", { length: 255 }).primaryKey(),
  userId: int("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: varchar("token", { length: 512 }).notNull().unique(),
  expiresAt: int("expires_at").notNull(), // Unix timestamp
  createdAt: int("created_at").notNull(),
  revokedAt: int("revoked_at"), // NULL = active, set to revoke
});

/**
 * Roles table
 */
export const roles = mysqlTable("roles", {
  id: int("id").autoincrement().primaryKey(),
  nameAr: varchar("name_ar", { length: 255 }).notNull().unique(),
  nameEn: varchar("name_en", { length: 255 }).notNull().unique(),
  description: text("description"),
  isSystem: int("is_system").default(0), // 1 = system role, cannot delete
  createdAt: int("created_at").notNull(),
  updatedAt: int("updated_at").notNull(),
});

/**
 * Permissions table
 */
export const permissions = mysqlTable("permissions", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 100 }).notNull().unique(), // e.g., "workers.read", "payroll.approve"
  nameAr: varchar("name_ar", { length: 255 }).notNull(),
  nameEn: varchar("name_en", { length: 255 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 50 }).notNull(), // e.g., "workers", "payroll", "users"
  createdAt: int("created_at").notNull(),
});

/**
 * Role-Permission mapping
 */
export const rolePermissions = mysqlTable(
  "role_permissions",
  {
    roleId: int("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionId: int("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.permissionId] }),
  ]
);

/**
 * User-Role mapping
 */
export const userRoles = mysqlTable(
  "user_roles",
  {
    userId: int("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: int("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    assignedAt: int("assigned_at").notNull(),
    assignedBy: int("assigned_by").references(() => users.id),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.roleId] }),
  ]
);

/**
 * Login attempts for rate limiting
 */
export const loginAttempts = mysqlTable("login_attempts", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  success: int("success").notNull(), // 1 = success, 0 = failed
  ipAddress: varchar("ip_address", { length: 45 }),
  userAgent: text("user_agent"),
  attemptedAt: int("attempted_at").notNull(),
});

/** Optional account restriction. No row means unrestricted; [] means no centers. */
export const userAccessScopes = mysqlTable("user_access_scopes", {
  userId: int("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  costCenterIds: json("cost_center_ids").$type<number[]>().notNull(),
});

// Update users table to add local auth fields
// ALTER TABLE users ADD COLUMN password_hash TEXT;
// ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1;
// ALTER TABLE users ADD COLUMN last_login_at INTEGER;
// Policy Center: immutable, effective-dated policy and work-hour history.
// A null slot list restores inheritance. An empty list disables scheduled breaks.
export const workBreakPolicies = mysqlTable("work_break_policies", {
  id: int("id").autoincrement().primaryKey(),
  scope: mysqlEnum("scope", ["organization", "center", "department", "worker"]).notNull(),
  targetId: int("target_id").notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  slots: json("slots").$type<number[]>(),
  graceMinutes: int("grace_minutes").notNull(),
  createdBy: int("created_by").notNull(),
  reason: text("reason").notNull(),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, table => ({ scopeDay: uniqueIndex("uq_break_scope_day").on(table.scope, table.targetId, table.effectiveFrom) }));

export const workBreakDays = mysqlTable("work_break_days", {
  workerId: int("worker_id").notNull(),
  workDate: date("work_date", { mode: "string" }).notNull(),
  ruleId: int("rule_id"),
  slots: json("slots").$type<number[]>().notNull(),
  graceMinutes: int("grace_minutes").notNull(),
  approvedBy: int("approved_by").notNull(),
  approvedAt: datetime("approved_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, table => ({ pk: primaryKey({ columns: [table.workerId, table.workDate] }) }));

export const workPolicyVersions = mysqlTable("work_policy_versions", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  engineVersion: varchar("engine_version", { length: 32 }).default("wardia-policy-v1").notNull(),
  rules: json("rules").$type<Record<string, number>>().notNull(),
  createdBy: int("created_by").notNull(),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
  reason: text("reason").notNull(),
}, (table) => ({ effectiveUnique: uniqueIndex("uq_work_policy_effective").on(table.effectiveFrom) }));

export const workerOvertimePolicies = mysqlTable("worker_overtime_policies", {
  id: int("id").autoincrement().primaryKey(),
  workerId: int("worker_id").notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  mode: mysqlEnum("overtime_mode", ["daily", "weekly"]).notNull(),
  weeklyMinutes: int("weekly_minutes").default(3780).notNull(),
  createdBy: int("created_by").notNull(),
  reason: text("reason").notNull(),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, table => ({ effectiveIndex: index("idx_worker_overtime_effective").on(table.workerId, table.effectiveFrom, table.id) }));

export const workerPolicyHours = mysqlTable("worker_policy_hours", {
  id: int("id").autoincrement().primaryKey(),
  workerId: int("worker_id").notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  requiredMinutes: int("required_minutes").notNull(),
  hoursIncludeBreak: boolean("hours_include_break").default(false).notNull(),
  breakMinutes: int("break_minutes"),
  weeklyRestDay: int("weekly_rest_day"),
  createdBy: int("created_by").notNull(),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
  reason: text("reason").notNull(),
}, (table) => ({ effectiveIndex: index("idx_worker_policy_hours_effective").on(table.workerId, table.effectiveFrom, table.id) }));

export const workPolicyEvaluations = mysqlTable("work_policy_evaluations", {
  id: char("id", { length: 36 }).primaryKey(),
  workerId: int("worker_id").notNull(),
  workDate: date("work_date", { mode: "string" }).notNull(),
  policyVersionId: int("policy_version_id").notNull(),
  contentHash: char("content_hash", { length: 64 }).notNull(),
  inputSnapshot: json("input_snapshot").$type<Record<string, unknown>>().notNull(),
  resultSnapshot: json("result_snapshot").$type<Record<string, unknown>>().notNull(),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, (table) => ({
  contentIndex: index("idx_work_policy_evaluation_content").on(table.workerId, table.workDate, table.policyVersionId, table.contentHash),
  workerDateIndex: index("idx_work_policy_evaluation_day").on(table.workerId, table.workDate, table.createdAt),
}));

export const workPolicyReviews = mysqlTable("work_policy_reviews", {
  id: char("id", { length: 36 }).primaryKey(),
  caseKey: char("case_key", { length: 64 }).notNull(),
  workerId: int("worker_id").notNull(),
  workDate: date("work_date", { mode: "string" }).notNull(),
  periodId: int("period_id"),
  kind: varchar("kind", { length: 32 }).notNull(),
  minutes: decimal("minutes", { precision: 10, scale: 4, mode: "number" }).default(0).notNull(),
  note: text("note").notNull(),
  status: varchar("status", { length: 32 }).default("awaiting_explanation").notNull(),
  evaluationId: char("evaluation_id", { length: 36 }).notNull(),
  issueHash: char("issue_hash", { length: 64 }).notNull(),
  explanation: text("explanation"),
  attendanceClaim: varchar("attendance_claim", { length: 16 }),
  departureAuthorization: varchar("departure_authorization", { length: 16 }),
  explainedBy: int("explained_by"),
  explainedAt: datetime("explained_at", { fsp: 6 }),
  resolution: varchar("resolution", { length: 32 }),
  resolutionNote: text("resolution_note"),
  resolvedBy: int("resolved_by"),
  resolvedAt: datetime("resolved_at", { fsp: 6 }),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
  updatedAt: datetime("updated_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, (table) => ({
  caseUnique: uniqueIndex("uq_work_policy_review_case").on(table.caseKey),
  queueIndex: index("idx_work_policy_review_queue").on(table.status, table.workDate, table.workerId),
}));

export const workPolicyReviewEvents = mysqlTable("work_policy_review_events", {
  id: char("id", { length: 36 }).primaryKey(),
  reviewId: char("review_id", { length: 36 }).notNull(),
  actorId: int("actor_id"),
  action: varchar("action", { length: 32 }).notNull(),
  beforeSnapshot: json("before_snapshot").$type<Record<string, unknown>>(),
  afterSnapshot: json("after_snapshot").$type<Record<string, unknown>>().notNull(),
  reason: text("reason"),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, (table) => ({ reviewIndex: index("idx_work_policy_review_event").on(table.reviewId, table.createdAt) }));

export const workPolicyOutbox = mysqlTable("work_policy_outbox", {
  id: char("id", { length: 36 }).primaryKey(),
  eventKey: char("event_key", { length: 64 }).notNull(),
  workerId: int("worker_id").notNull(),
  workDate: date("work_date", { mode: "string" }).notNull(),
  action: varchar("action", { length: 64 }).notNull(),
  payload: json("payload").$type<Record<string, unknown>>().notNull(),
  status: varchar("status", { length: 24 }).default("pending").notNull(),
  attempts: int("attempts").default(0).notNull(),
  claimedAt: datetime("claimed_at", { fsp: 6 }),
  completedAt: datetime("completed_at", { fsp: 6 }),
  lastError: varchar("last_error", { length: 500 }),
  createdAt: datetime("created_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
}, (table) => ({
  eventUnique: uniqueIndex("uq_work_policy_outbox_event").on(table.eventKey),
  pendingIndex: index("idx_work_policy_outbox_pending").on(table.status, table.createdAt),
}));

/** Rest moves are dated decisions; the usual rest weekday is not overwritten. */
export const workPolicyRestMoves = mysqlTable("work_policy_rest_moves", {
  id: char("id", { length: 36 }).primaryKey(),
  workerId: int("worker_id").notNull(),
  originalDate: date("original_date", { mode: "string" }).notNull(),
  replacementDate: date("replacement_date", { mode: "string" }).notNull(),
  status: varchar("status", { length: 24 }).notNull(),
  reason: text("reason").notNull(),
  requestedBy: int("requested_by").notNull(),
  requestedAt: datetime("requested_at", { fsp: 6 }).default(sql`CURRENT_TIMESTAMP(6)`).notNull(),
  decidedBy: int("decided_by"),
  decidedAt: datetime("decided_at", { fsp: 6 }),
  decisionNote: text("decision_note"),
  originalSnapshot: json("original_snapshot").$type<Record<string, unknown>>().notNull(),
  history: json("history").$type<Record<string, unknown>[]>().notNull(),
}, (table) => ({
  workerDateIndex: index("idx_work_policy_rest_worker").on(table.workerId, table.originalDate),
  queueIndex: index("idx_work_policy_rest_queue").on(table.status, table.requestedAt),
}));
