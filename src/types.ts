export type UserRole = 'ADMIN' | 'STAFF' | 'PAYROLL' | 'SHIFT_MANAGER' | 'BRANCH_MANAGER';

export interface User {
  id: string;
  employeeId: string;
  name: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  email: string;
  pin: string;
  role: UserRole;
  department?: string;
  branch?: string;
  position: string;
  hourlyRate: number;
  dateHired?: string;
  status: 'ACTIVE' | 'INACTIVE';
  avatarUrl?: string;
}

export type PunchType = 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN';

export interface BiometricPunch {
  id: string;
  employeeId: string;
  timestamp: string; // YYYY-MM-DD HH:mm:ss
  type: PunchType;
  deviceId?: string;
}

export interface RawBiometricRow {
  employeeId: string;
  firstName: string;
  date: string;
  weekday: string;
  breakDuration: string | number;
  clockIn: string;
  clockOut: string;
  totalHours: number;
  workedHours: number;
  breakOut?: string;
  breakIn?: string;
  breakHours?: number;
  totalOT?: number;
}

export type AttendanceStatus =
  | 'COMPLETE'
  | 'UNDERTIME'
  | 'OVERTIME'
  | 'OVERBREAK'
  | 'MISSING_IN'
  | 'MISSING_OUT'
  | 'LACKING'
  | 'ABSENT'
  | 'DISPUTED'
  | 'ADJUSTED'
  | 'LEAVE';

export interface AttendanceSummaryDaily {
  id: string;
  employeeId: string;
  employeeName: string;
  department?: string;
  date: string; // YYYY-MM-DD
  weekday: string;
  firstIn: string | null; // YYYY-MM-DD HH:mm:ss or HH:mm
  breakOut?: string | null;
  breakIn?: string | null;
  lastOut: string | null;
  totalBreakMinutes: number;
  netHoursWorked: number;
  undertimeHours: number; // e.g. 0.8 if 7.2 hrs worked
  overtimeHours: number; // e.g. 2.0 if 10.0 hrs worked
  ctoHoursEarned?: number; // CTO earned if netHoursWorked > 10 hrs (excess beyond 10h threshold)
  targetHours: number;    // Always 8.0 for Flexitime
  status: AttendanceStatus;
  anomalies: string[];
  punches: BiometricPunch[];
  isAdjusted?: boolean;
  adjustmentNote?: string;
  adjustedFields?: string[];
  uploadedByUserId?: string;
  uploadedByName?: string;
  uploadedByRole?: string;
  branch?: string;
  uploadBatchId?: string;
  uploadedFileName?: string;
  uploadedFileFormat?: 'XLS' | 'XLSX' | 'DAT' | 'TXT';
  uploadedFileSizeBytes?: number;
  uploadedAt?: string;
  uploadRawRowsCount?: number;
  uploadCleanedPunchesCount?: number;
  uploadWarnings?: string[];
  uploadRawHeaders?: string[];
  rawUploadRows?: Record<string, string | number>[];
  uploadExtraRawRows?: Record<string, string | number>[];
}

export type CtoStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type CtoRequestType = 'LEAVE' | 'CREDIT';

export interface CtoRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  department?: string;
  branch?: string;
  date: string; // YYYY-MM-DD
  hoursRequested: number; // e.g. 8.0 for leave, or 1.5 for CTO credit
  requestType?: CtoRequestType; // 'CREDIT' (Earn CTO) or 'LEAVE' (Use CTO)
  reason: string;
  status: CtoStatus;
  submittedAt: string;
  reviewedBy?: string;
  reviewNotes?: string;
  managerApproved?: boolean;
  managerApprovedBy?: string;
  managerApprovedAt?: string;
  payrollApproved?: boolean;
  payrollApprovedBy?: string;
  payrollApprovedAt?: string;
}

export interface CtoManualAdjustment {
  id: string;
  employeeId: string;
  employeeName: string;
  amount: number; // positive to add, negative to deduct
  type: 'ADDITION' | 'DEDUCTION';
  reason: string;
  adjustedBy: string;
  timestamp: string;
}

export type DisputeType =
  | 'MISSING_PUNCH'
  | 'OVERTIME_CLAIM'
  | 'UNDERTIME_EXPLANATION'
  | 'INCORRECT_HOURS'
  | 'Time-in'
  | 'Time-out'
  | 'Break-in'
  | 'Break-out'
  | 'Full Shift';

export type DisputeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface DisputeSummarySnapshot {
  existed: boolean;
  summaryId: string;
  status?: AttendanceStatus;
  firstIn?: string | null;
  lastOut?: string | null;
  breakOut?: string | null;
  breakIn?: string | null;
  totalBreakMinutes?: number;
  netHoursWorked?: number;
  undertimeHours?: number;
  overtimeHours?: number;
  ctoHoursEarned?: number;
  anomalies?: string[];
  isAdjusted?: boolean;
  adjustmentNote?: string | null;
  adjustedFields?: string[];
}

export interface DisputeRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  department?: string;
  branch?: string;
  date: string;
  type: DisputeType | string;
  category?: 'Time-in' | 'Time-out' | 'Break-in' | 'Break-out' | 'Full Shift' | string;
  reason: string;
  requestedClockIn?: string;
  requestedClockOut?: string;
  requestedBreakOut?: string;
  requestedBreakIn?: string;
  requestedHours?: number;
  attachmentName?: string;
  attachmentUrl?: string; // base64 data URL
  status: DisputeStatus;
  submittedAt: string;
  adminNotes?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  approvedAt?: string;
  disapprovedAt?: string;
  disapprovedBy?: string;
  managerApproved?: boolean;
  managerApprovedBy?: string;
  managerApprovedAt?: string;
  payrollApproved?: boolean;
  payrollApprovedBy?: string;
  payrollApprovedAt?: string;
  preApprovalSummarySnapshot?: DisputeSummarySnapshot;
}

export interface PayrollPeriodSummary {
  employeeId: string;
  employeeName: string;
  department?: string;
  startDate: string;
  endDate: string;
  daysWorked: number;
  regularHours: number;
  overtimeHours: number;
  undertimeHours: number;
  totalNetHours: number;
  approvedAdjustmentsCount: number;
}

export interface GoogleSheetsSyncConfig {
  sheetId: string;
  sheetUrl: string;
  lastSyncedAt?: string;
  autoSyncEnabled: boolean;
}

export type ActivityActionType =
  | 'DISPUTE_APPROVAL'
  | 'DISPUTE_REJECTION'
  | 'DISPUTE_FILING'
  | 'CTO_FILING'
  | 'CTO_APPROVAL'
  | 'CTO_REJECTION'
  | 'MANUAL_ADJUSTMENT'
  | 'CTO_ADJUSTMENT'
  | 'DATA_CLEAR'
  | 'SCHEDULE_UPDATE'
  | 'USER_MANAGEMENT'
  | 'BIOMETRIC_UPLOAD'
  | 'TICKET_MANAGEMENT'
  | 'AUTH'
  | 'SYSTEM_EVENT';

export interface ActivityLog {
  id: string;
  timestamp: string; // ISO string or readable format
  userName: string;
  userRole: UserRole | string;
  userEmail?: string;
  actionType: ActivityActionType;
  actionCategory?: string; // e.g. 'Disputes', 'Data Clear', 'Adjustments', 'Schedules', 'Users', 'Biometrics'
  details: string;
  targetId?: string;
}

export interface SyncLog {
  id: string;
  syncedAt: string;
  syncedBy: string;
  rawLogsCount: number;
  dailySummariesCount: number;
  payrollSummariesCount: number;
  status: 'SUCCESS' | 'FAILED';
  sheetUrl: string;
  message: string;
}

// Warehouse Inventory Management & Stock Transfers (STR) Types
export type WarehouseBranchCode =
  | 'YC-EBLC'
  | 'YC-RMOS'
  | 'YC-TLSY'
  | 'YC-CBA'
  | 'YC-CEB'
  | 'YC-SMSC'
  | 'YC-EBLC-STORE'
  | 'YC-RMOS-STORE'
  | 'YC-TLSY-STORE'
  | 'YC-CBA-STORE'
  | 'YC-CEB-STORE'
  | 'YC-SMSC-STORE';

export interface WarehouseBranchInfo {
  code: WarehouseBranchCode;
  name: string;
  strPrefix: string;
  branchType?: 'WAREHOUSE' | 'STORE';
  isMonitored?: boolean;
}

export interface WarehouseCategory {
  id: string;
  name: string;
  sortOrder?: number;
  updatedAt: string;
  updatedBy?: string;
}

export type StockMovementType =
  | 'STOCK_IN'
  | 'STOCK_OUT'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT';

export interface WarehouseInventoryItem {
  id: string;
  itemCode?: string;
  description: string;
  category: string;
  batchNo: string;
  uom: string;
  unitPrice: number;
  branchCode: WarehouseBranchCode;
  branchName: string;
  quantity: number;
  reorderLevel?: number;
  expiryDate?: string; // ISO YYYY-MM-DD
  updatedAt: string;
  updatedBy?: string;
}

export type StockMovementStatus =
  | 'PENDING'
  | 'RECEIVED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface StockMovementEntry {
  id: string;
  date: string; // YYYY-MM-DD
  timestamp: string; // ISO string
  movementType: StockMovementType;
  status?: StockMovementStatus;
  branchCode: WarehouseBranchCode;
  branchName: string;
  counterpartyBranchCode?: WarehouseBranchCode;
  counterpartyBranchName?: string;
  fromBranchCode?: WarehouseBranchCode | string;
  fromBranchName?: string;
  toBranchCode?: WarehouseBranchCode | string;
  toBranchName?: string;
  itemId: string;
  itemCode?: string;
  description: string;
  category: string;
  batchNo: string;
  uom: string;
  unitPrice: number;
  quantity: number;
  previousQty: number;
  newQty: number;
  refNumber: string; // STR Ref # or Stock In/Out Ref #
  transferNumber?: string;
  bulkBatchId?: string;
  sourceFileName?: string;
  expiryDate?: string;
  performedBy: string;
  notes?: string;
}

export interface StockTransferLineItem {
  id: string;
  itemId?: string;
  itemCode?: string;
  description: string;
  category: string;
  batchNo: string;
  uom: string;
  unitPrice: number;
  quantity: number;
  itemStatus?: 'APPROVED' | 'CANCELLED';
  cancelReason?: string;
}

export interface StockTransferRequisition {
  id: string;
  transferNumber: string; // e.g. TRF-20261115-001
  strRefNumber: string;   // e.g. STR E-0001
  date: string;           // YYYY-MM-DD
  fromBranchCode: WarehouseBranchCode; // Issuing Branch
  fromBranchName: string;
  toBranchCode: WarehouseBranchCode;   // Requesting Branch
  toBranchName: string;
  items: StockTransferLineItem[];
  preparedBy: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewedByUserId?: string;
  receivedBy: string;
  receivedAt?: string;
  receivedByUserId?: string;
  receivedByRole?: string;
  remarks?: string;
  status: 'PENDING' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED';
  createdAt: string;
  createdByUserId?: string;
}

// Store Concern Ticketing System Types
export type StoreTicketStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'ON_HOLD'
  | 'DONE'
  | 'CANCELLED';

export type StoreTicketCategory =
  | 'Equipment'
  | 'IT'
  | 'Supplies'
  | 'Facility'
  | 'Other';

export type StoreTicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface StoreTicketStatusHistoryEntry {
  status: StoreTicketStatus;
  changedBy: string;
  changedByRole?: string;
  changedAt: string;
  note?: string;
}

export interface StoreTicketAttachment {
  id: string;
  name: string;
  dataUrl: string;
  sizeBytes?: number;
  uploadedAt: string;
}

export interface StoreTicket {
  id: string;
  ticketNumber: string; // e.g. TCK-20261120-001
  branch: string;       // Requesting branch e.g. YC Ebloc
  category: StoreTicketCategory;
  priority: StoreTicketPriority;
  subject: string;
  description: string;
  attachments?: StoreTicketAttachment[];
  status: StoreTicketStatus;
  requestedByUserId: string;
  requestedByEmployeeId: string;
  requestedByName: string;
  requestedByRole: UserRole | string;
  adminNotes?: string;
  updatedBy?: string;
  updatedAt?: string;
  resolvedAt?: string;
  createdAt: string;
  statusHistory?: StoreTicketStatusHistoryEntry[];
}

export type AdminAlertCategoryKey =
  | 'STR'
  | 'LOW_STOCK'
  | 'NEAR_EXPIRY'
  | 'DISPUTE'
  | 'CTO'
  | 'ATTENDANCE'
  | 'TICKET';

export interface AdminEmailNotificationConfig {
  id: string;
  enabled: boolean;
  recipientEmail: string;
  enabledCategories: AdminAlertCategoryKey[];
  updatedAt: string;
  updatedBy?: string;
  lastSentAt?: string;
  lastStatus?: 'SENT' | 'NOT_CONFIGURED' | 'ERROR';
  lastError?: string;
}

export interface EmailedAdminAlertRecord {
  id: string;
  alertId: string;
  recipientEmail: string;
  sentAt: string;
  category: string;
  title: string;
}

export type AdminEmailAlertCategory =
  | 'STR'
  | 'LOW_STOCK'
  | 'NEAR_EXPIRY'
  | 'DISPUTE'
  | 'CTO'
  | 'ATTENDANCE';

export interface AdminEmailSettings {
  id: string;
  recipientEmail: string;
  enabled: boolean;
  autoSendOnNewAlert: boolean;
  categories: AdminEmailAlertCategory[];
  lastSentAt?: string;
  lastSentSummary?: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface UploadedBiometricFile {
  id: string;
  fileName: string;
  fileFormat: 'XLS' | 'XLSX' | 'DAT' | 'TXT';
  fileSizeBytes: number;
  uploadedAt: string;
  uploadedByUserId?: string;
  uploadedByName: string;
  uploadedByRole: UserRole | string;
  branch: string;
  branches: string[];
  rawRowsCount: number;
  cleanedPunchesCount: number;
  summariesCount: number;
  employeeCount: number;
  dateStart?: string;
  dateEnd?: string;
  warnings?: string[];
  summaryIds: string[];
}
