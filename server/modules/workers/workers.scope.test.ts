import { beforeEach, describe, expect, it, vi } from "vitest";
const repository = vi.hoisted(() => ({
  getWorkerById: vi.fn(),
  getWorkerByEmployeeId: vi.fn(),
  listWorkers: vi.fn(),
  getAllActiveWorkers: vi.fn(),
  getAllDepartments: vi.fn(),
  getDutySettings: vi.fn(),
  saveDutySettings: vi.fn(),
  getAllLocations: vi.fn(),
  getDepartmentById:vi.fn(),getJobTitleById:vi.fn(),insertWorker:vi.fn(),
}));
const scope = vi.hoisted(() => ({getScopedWorkerIds:vi.fn(),assertWorkerInScope:vi.fn(),assertCostCenterScope:vi.fn()}));
vi.mock("../../shared/worker-scope", () => scope);
vi.mock("./workers.repository", () => repository);
vi.mock("../../shared/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("../translations/worker-name-translation",()=>({getNameTranslationAttempt:()=>"unknown",getNameTranslationConfiguration:()=>({}),scheduleWorkerNameTranslation:vi.fn()}));
import { workersRouter } from "./workers.router";

const caller = (role: "supervisor" | "admin") =>
  workersRouter.createCaller({ user: { id: 7, role } } as any);
beforeEach(() => {
  vi.clearAllMocks();
  scope.getScopedWorkerIds.mockImplementation(async user => user.role === "supervisor" ? [11] : undefined);
  scope.assertWorkerInScope.mockResolvedValue(undefined);
  scope.assertCostCenterScope.mockResolvedValue(undefined);
  repository.getWorkerById.mockImplementation(async (id, scope) =>
    scope === 7 && id !== 11 ? undefined : { id, nameAr: "عامل" },
  );
  repository.getWorkerByEmployeeId.mockImplementation(async (id, scope) =>
    scope === 7 && id !== "W11" ? undefined : { id: 11 },
  );
  repository.listWorkers.mockResolvedValue({ items: [], total: 0 });
  repository.getAllActiveWorkers.mockResolvedValue([]);
  repository.getAllDepartments.mockResolvedValue([]);
  repository.getAllLocations.mockResolvedValue([]);
  repository.getDepartmentById.mockResolvedValue({id:1,isActive:true});repository.getJobTitleById.mockResolvedValue({id:1,departmentId:1,isActive:true});repository.insertWorker.mockResolvedValue({id:12});
});
describe("supervisor worker access", () => {
  it("does not let an explicit worker-update grant override the administration-only hours policy",async()=>{
    const api=workersRouter.createCaller({user:{id:7,role:"supervisor",permissions:["workers:update"]}} as any);
    await expect(api.updateDutySettings({workerId:11,requiredDailyHours:8,weeklyRestDay:5,branch:null})).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(repository.getDutySettings).not.toHaveBeenCalled();expect(repository.saveDutySettings).not.toHaveBeenCalled();
  });
  it("rejects a retrospective base-hour change even for an administrator",async()=>{
    await expect(caller("admin").updateDutySettings({workerId:11,requiredDailyHours:8,weeklyRestDay:5,branch:null,effectiveFrom:"2000-01-01"})).rejects.toMatchObject({code:"BAD_REQUEST"});
    expect(repository.saveDutySettings).not.toHaveBeenCalled();
  });
  it("checks worker scope before returning a translation attempt and never returns credentials", async () => {
    const result = await caller("supervisor").nameTranslationStatus({ workerId: 11 });
    expect(scope.assertWorkerInScope).toHaveBeenCalledWith(expect.anything(), 11);
    expect(Object.keys(result).sort()).toEqual(["attempt", "configuration"]);
    scope.assertWorkerInScope.mockRejectedValueOnce(new Error("out of scope"));
    await expect(caller("supervisor").nameTranslationStatus({ workerId: 99 })).rejects.toThrow("out of scope");
  });
  it("scopes paginated results, totals, the full list and worker reference rows to the current supervisor account", async () => {
    const api = caller("supervisor");
    await api.list({ page: 1, pageSize: 50 });
    await api.listAll();
    await api.referenceData();
    expect(repository.listWorkers).toHaveBeenCalledWith(
      expect.objectContaining({ supervisorUserId: 7 }),
    );
    expect(repository.getAllActiveWorkers).toHaveBeenNthCalledWith(1, 7, [11]);
    expect(repository.getAllActiveWorkers).toHaveBeenNthCalledWith(2, 7, [11]);
    expect(repository.listWorkers).toHaveBeenCalledWith(expect.objectContaining({workerIds:[11]}));
  });
  it("allows a linked worker but rejects guessed worker IDs and employee numbers outside the supervisor scope", async () => {
    const api = caller("supervisor");
    expect(await api.getById({ id: 11 })).toMatchObject({ id: 11 });
    await expect(api.getById({ id: 99 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      api.getByEmployeeId({ employeeId: "w99" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(repository.getWorkerByEmployeeId).toHaveBeenCalledWith("W99", 7);
  });
  it("preserves administrator access and rejects duty-setting writes from supervisors before reading or writing the database", async () => {
    expect(await caller("admin").getById({ id: 99 })).toMatchObject({ id: 99 });
    await expect(
      caller("supervisor").updateDutySettings({
        workerId: 11,
        requiredDailyHours: 9,
        weeklyRestDay: 6,
        branch: null,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(repository.saveDutySettings).not.toHaveBeenCalled();
    expect(repository.getDutySettings).not.toHaveBeenCalled();
  });
  it("updates the default daily ceiling alongside required hours and rejects crossing a separately configured ceiling", async () => {
    repository.getDutySettings.mockResolvedValue({
      requiredHoursPerDay: "9",
      maxDailyHours: "9",
      branch: "QA_CC",
      weeklyRestDay: 5,
    });
    repository.saveDutySettings.mockResolvedValue({
      requiredHoursPerDay: "10",
      maxDailyHours: "10",
      branch: "QA_CC",
      weeklyRestDay: 5,
    });
    const input = {
      workerId: 11,
      requiredDailyHours: 10,
      weeklyRestDay: 5,
      branch: "QA_CC",
    };
    await caller("admin").updateDutySettings(input);
    expect(repository.saveDutySettings).toHaveBeenCalledWith(11, expect.objectContaining({...input,changedBy:7,effectiveFrom:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)}), 10);
    repository.saveDutySettings.mockClear();
    repository.getDutySettings.mockResolvedValue({
      requiredHoursPerDay: "9",
      maxDailyHours: "12",
      branch: "QA_CC",
      weeklyRestDay: 5,
    });
    await expect(
      caller("admin").updateDutySettings({ ...input, requiredDailyHours: 13 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(repository.saveDutySettings).not.toHaveBeenCalled();
  });
  it("restricts changes to a future Sunday and administrative users",async()=>{
    const input={workerId:11,requiredDailyHours:9,weeklyRestDay:5,branch:null,effectiveFrom:"2099-01-04",
      overtimePolicy:{mode:"weekly" as const,weeklyMinutes:3450}};
    const api=workersRouter.createCaller({user:{id:7,role:"supervisor",permissions:["workers:update"]}} as any);
    await expect(api.updateDutySettings(input)).rejects.toMatchObject({code:"FORBIDDEN"});
    await expect(caller("admin").updateDutySettings({...input,effectiveFrom:"2099-01-05"})).rejects.toMatchObject({code:"BAD_REQUEST"});
    await expect(caller("admin").updateDutySettings({...input,overtimePolicy:{mode:"weekly",weeklyMinutes:0}})).rejects.toMatchObject({code:"BAD_REQUEST"});
    await caller("admin").updateDutySettings(input);
    expect(repository.saveDutySettings).toHaveBeenCalledWith(11,expect.objectContaining({...input,overtimePolicy:{mode:"weekly",weeklyMinutes:3240}}),expect.any(Number));
  });
  it("calculates the daily ceiling from net work hours while keeping entered gross metadata for the save path",async()=>{
    repository.getDutySettings.mockResolvedValue({requiredHoursPerDay:"9.00",maxDailyHours:"9.00",branch:null,weeklyRestDay:5});
    await caller("admin").updateDutySettings({workerId:11,requiredDailyHours:10,hoursIncludeBreak:true,breakMinutes:30,weeklyRestDay:5,branch:null});
    expect(repository.saveDutySettings).toHaveBeenCalledWith(11,expect.objectContaining({requiredDailyHours:10,hoursIncludeBreak:true,breakMinutes:30}),9.5);
  });
  it("never spreads break metadata into workers when creating a worker without a selected location",async()=>{
    repository.getWorkerByEmployeeId.mockResolvedValue(undefined);
    await caller("admin").create({employeeId:"1234",nameAr:"عامل جديد",phoneNumber:"966530212976",departmentId:1,jobTitleId:1,status:"active",requiredDailyHours:10,hoursIncludeBreak:true,breakMinutes:45});
    const worker=repository.insertWorker.mock.calls[0][0];
    expect(worker).not.toHaveProperty("requiredDailyHours");expect(worker).not.toHaveProperty("hoursIncludeBreak");expect(worker).not.toHaveProperty("breakMinutes");
    expect(repository.saveDutySettings).toHaveBeenCalledWith(12,expect.objectContaining({requiredDailyHours:10,hoursIncludeBreak:true,breakMinutes:45,branch:null}),9.25);
  });
});
