import * as XLSX from 'xlsx';
import { AttendanceSummaryDaily, DisputeRequest, User } from '../types';
import {
  calculateGrossHours,
  formatDateMDYYYY,
  formatTime12Hr,
  getBreakTimes,
  getFilteredSummariesWithAbsents,
  parseToYYYYMMDD,
  resolveSummaryBranch,
} from './timeFormatters';
import { getAdjustedDisplayTime, isFieldAdjusted } from './adjustmentHelper';

export interface DtrExcelRow {
  'Employee ID': string;
  'Employee Name': string;
  Branch: string;
  Department: string;
  Date: string;
  Day: string;
  'Clock In (Time-In)': string;
  'Break Out': string;
  'Break In': string;
  'Clock Out (Time-Out)': string;
  'Time Adjusted': string;
  'Total Break (Mins)': string;
  'Gross Hours': string;
  'Worked Hours (Net)': string;
  'Undertime Deficit': string;
  'Overtime Hours': string;
  Status: string;
  Remarks: string;
}

export interface BulkDtrExportOptions {
  users: User[];
  targetUsers: User[];
  summaries: AttendanceSummaryDaily[];
  disputes: DisputeRequest[];
  startDate?: string;
  endDate?: string;
  branchLabel?: string;
  layout: 'CONSOLIDATED' | 'PER_EMPLOYEE';
  includeZeroLogEmployees: boolean;
}

export interface BulkDtrExportResult {
  filename: string;
  employeeCount: number;
  rowCount: number;
}

const isValidTimeVal = (val?: string | null): boolean =>
  Boolean(val && val !== 'No Data' && val !== '--' && val !== '--:--' && val !== 'MISSING');

export function buildDtrExcelRowsForUser(
  user: User,
  logs: AttendanceSummaryDaily[],
  allUsers: User[],
  disputes: DisputeRequest[] = []
): {
  rows: DtrExcelRow[];
  daysWorked: number;
  absentDays: number;
  adjustedDays: number;
  totalNetHours: number;
  totalUndertimeHours: number;
  totalOvertimeHours: number;
} {
  let daysWorked = 0;
  let absentDays = 0;
  let adjustedDays = 0;
  let totalNetHours = 0;
  let totalUndertimeHours = 0;
  let totalOvertimeHours = 0;

  const rows: DtrExcelRow[] = logs.map((s) => {
    const breakTimes = getBreakTimes(s.punches);
    const targetDate = parseToYYYYMMDD(s.date);

    const isClockInAdj = isFieldAdjusted(s, 'firstIn', disputes);
    const isBreakOutAdj = isFieldAdjusted(s, 'breakOut', disputes);
    const isBreakInAdj = isFieldAdjusted(s, 'breakIn', disputes);
    const isClockOutAdj = isFieldAdjusted(s, 'lastOut', disputes);

    const rawClockIn = getAdjustedDisplayTime(s, 'firstIn', disputes) || s.firstIn;
    const rawBreakOut = getAdjustedDisplayTime(s, 'breakOut', disputes) || s.breakOut;
    const rawBreakIn = getAdjustedDisplayTime(s, 'breakIn', disputes) || s.breakIn;
    const rawClockOut = getAdjustedDisplayTime(s, 'lastOut', disputes) || s.lastOut;

    const punchBreakOut = isValidTimeVal(breakTimes.breakOut) ? breakTimes.breakOut : null;
    const punchBreakIn = isValidTimeVal(breakTimes.breakIn) ? breakTimes.breakIn : null;

    const hasClockIn = isClockInAdj || isValidTimeVal(rawClockIn);
    const hasClockOut = isClockOutAdj || isValidTimeVal(rawClockOut);
    const hasBreakOut = isBreakOutAdj || isValidTimeVal(rawBreakOut) || Boolean(punchBreakOut);
    const hasBreakIn = isBreakInAdj || isValidTimeVal(rawBreakIn) || Boolean(punchBreakIn);

    const anyAdjusted = Boolean(
      s.isAdjusted || isClockInAdj || isBreakOutAdj || isBreakInAdj || isClockOutAdj
    );
    const isAbsent = s.status === 'ABSENT' && !anyAdjusted && !hasClockIn && !hasClockOut;
    const isPresent =
      !isAbsent && (hasClockIn || hasClockOut || (Number(s.netHoursWorked) || 0) > 0 || anyAdjusted);

    const isMissingClockIn = isPresent && !hasClockIn;
    const isMissingBreakOut = isPresent && !hasBreakOut;
    const isMissingBreakIn = isPresent && !hasBreakIn;
    const isMissingClockOut = isPresent && !hasClockOut;

    const clockInStr = isValidTimeVal(rawClockIn)
      ? formatTime12Hr(rawClockIn)
      : isClockInAdj
      ? '08:00 AM'
      : 'No Data';

    const breakOutStr = isValidTimeVal(rawBreakOut)
      ? formatTime12Hr(rawBreakOut)
      : punchBreakOut
      ? punchBreakOut
      : isBreakOutAdj
      ? '12:00 PM'
      : isMissingBreakOut
      ? 'Missing Break-Out'
      : 'No Data';

    const breakInStr = isValidTimeVal(rawBreakIn)
      ? formatTime12Hr(rawBreakIn)
      : punchBreakIn
      ? punchBreakIn
      : isBreakInAdj
      ? '01:00 PM'
      : isMissingBreakIn
      ? 'Missing Break-In'
      : 'No Data';

    const clockOutStr = isValidTimeVal(rawClockOut)
      ? formatTime12Hr(rawClockOut)
      : isClockOutAdj
      ? '05:00 PM'
      : 'No Data';

    const effectiveInForGross = isValidTimeVal(rawClockIn)
      ? rawClockIn
      : isClockInAdj
      ? '08:00:00'
      : null;
    const effectiveOutForGross = isValidTimeVal(rawClockOut)
      ? rawClockOut
      : isClockOutAdj
      ? '17:00:00'
      : null;
    const grossHours = calculateGrossHours(effectiveInForGross, effectiveOutForGross);

    const matchingApprovedDisputes = disputes.filter(
      (d) =>
        d.employeeId === s.employeeId &&
        d.status === 'APPROVED' &&
        parseToYYYYMMDD(d.date || (d as { targetDate?: string }).targetDate || '') === targetDate
    );

    let netHours = Number(s.netHoursWorked) || 0;
    let undertimeHours = Number(s.undertimeHours) || 0;
    let overtimeHours = Number(s.overtimeHours) || 0;

    if (netHours === 0 && matchingApprovedDisputes.length > 0 && hasClockIn && hasClockOut) {
      const requestedHrs = matchingApprovedDisputes.find((d) => Number(d.requestedHours) > 0)?.requestedHours;
      netHours = Number(requestedHrs) || grossHours || 0;
      overtimeHours = netHours > 8.0 ? netHours - 8.0 : 0;
      undertimeHours = netHours < 8.0 && netHours > 0 ? 8.0 - netHours : 0;
    }

    if (isAbsent) {
      absentDays += 1;
    } else if (hasClockIn || hasClockOut || netHours > 0) {
      daysWorked += 1;
    }
    if (anyAdjusted) {
      adjustedDays += 1;
    }

    totalNetHours += netHours;
    totalUndertimeHours += undertimeHours;
    totalOvertimeHours += overtimeHours;

    const adjustedLabels: string[] = [];
    if (isClockInAdj) adjustedLabels.push(`Clock-In (${clockInStr})`);
    if (isBreakOutAdj) adjustedLabels.push(`Break-Out (${breakOutStr})`);
    if (isBreakInAdj) adjustedLabels.push(`Break-In (${breakInStr})`);
    if (isClockOutAdj) adjustedLabels.push(`Clock-Out (${clockOutStr})`);

    const missingLabels: string[] = [];
    if (isMissingClockIn) missingLabels.push('Clock-In');
    if (isMissingBreakOut) missingLabels.push('Break-Out');
    if (isMissingBreakIn) missingLabels.push('Break-In');
    if (isMissingClockOut) missingLabels.push('Clock-Out');

    const missingStatusNote = missingLabels.length > 0 ? `Missing ${missingLabels.join(', ')}` : null;

    const disputeRemarks = matchingApprovedDisputes
      .map((d) => {
        const cat = d.category || d.type || 'Time Adjustment';
        return `Time Adjustment (${cat}) Approved: ${d.reason}${d.adminNotes ? ` (Notes: ${d.adminNotes})` : ''}`;
      })
      .filter(Boolean);

    const existingAnomalies = Array.isArray(s.anomalies) ? s.anomalies : [];
    const combinedRemarks = Array.from(
      new Set([
        ...(missingStatusNote ? [missingStatusNote] : []),
        ...existingAnomalies,
        ...disputeRemarks.filter(
          (dr) => !existingAnomalies.some((a) => a.toLowerCase().includes(dr.toLowerCase().slice(0, 24)))
        ),
        ...(anyAdjusted && existingAnomalies.length === 0 && disputeRemarks.length === 0 && s.adjustmentNote
          ? [`Time Adjusted: ${s.adjustmentNote}`]
          : []),
      ])
    ).filter(Boolean);

    const isStaleMissingOrAbsent =
      s.status === 'ABSENT' ||
      s.status === 'MISSING_IN' ||
      s.status === 'MISSING_OUT' ||
      s.status === 'LACKING';

    const statusLabel = missingStatusNote
      ? missingStatusNote
      : anyAdjusted && isStaleMissingOrAbsent
      ? overtimeHours > 0
        ? 'OVERTIME'
        : undertimeHours > 0
        ? 'UNDERTIME'
        : 'ADJUSTED'
      : s.status;

    return {
      'Employee ID': user.employeeId,
      'Employee Name': user.name,
      Branch: resolveSummaryBranch(s, allUsers, user),
      Department: user.department,
      Date: formatDateMDYYYY(s.date),
      Day: s.weekday,
      'Clock In (Time-In)': clockInStr,
      'Break Out': breakOutStr,
      'Break In': breakInStr,
      'Clock Out (Time-Out)': clockOutStr,
      'Time Adjusted':
        adjustedLabels.length > 0 ? adjustedLabels.join('; ') : anyAdjusted ? 'Yes' : 'No',
      'Total Break (Mins)': `${s.totalBreakMinutes || 0}m`,
      'Gross Hours': (Number(grossHours) || 0).toFixed(1),
      'Worked Hours (Net)': netHours.toFixed(1),
      'Undertime Deficit': undertimeHours > 0 ? `-${undertimeHours.toFixed(1)}h` : '0.0h',
      'Overtime Hours': overtimeHours > 0 ? `+${overtimeHours.toFixed(1)}h` : '0.0h',
      Status: statusLabel,
      Remarks: combinedRemarks.join('; ') || 'OK',
    };
  });

  return {
    rows,
    daysWorked,
    absentDays,
    adjustedDays,
    totalNetHours,
    totalUndertimeHours,
    totalOvertimeHours,
  };
}

function applyDtrColumnWidths(ws: XLSX.WorkSheet, rows: object[]): void {
  if (!rows || rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  ws['!cols'] = headers.map((header) => {
    const maxLen = rows.reduce((max, row) => {
      const val = String((row as Record<string, unknown>)[header] ?? '');
      return Math.max(max, val.length);
    }, header.length);
    return { wch: Math.min(Math.max(maxLen + 3, 10), 46) };
  });
}

function makeUniqueSheetName(rawName: string, usedNames: Set<string>): string {
  const sanitized = rawName.replace(/[:\\/?*\[\]]/g, '').trim() || 'Sheet';
  let candidate = sanitized.slice(0, 31);
  let suffixIdx = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = `_${suffixIdx}`;
    candidate = `${sanitized.slice(0, 31 - suffix.length)}${suffix}`;
    suffixIdx += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export function exportSingleEmployeeDtrExcel(
  user: User,
  logs: AttendanceSummaryDaily[],
  allUsers: User[],
  disputes: DisputeRequest[] = []
): string {
  const { rows } = buildDtrExcelRowsForUser(user, logs, allUsers, disputes);
  const filename = `DTR_${user.employeeId || 'EMP'}_${(user.name || 'Employee').replace(/\s+/g, '_')}.xlsx`;
  const ws = XLSX.utils.json_to_sheet(rows);
  applyDtrColumnWidths(ws, rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Daily Time Record');
  XLSX.writeFile(wb, filename);
  return filename;
}

export function getLogsForUserInPeriod(
  user: User,
  summaries: AttendanceSummaryDaily[],
  startDate?: string,
  endDate?: string
): AttendanceSummaryDaily[] {
  let empSummaries = summaries.filter((s) => s.employeeId === user.employeeId);
  if (startDate && endDate) {
    empSummaries = getFilteredSummariesWithAbsents(
      empSummaries,
      [user],
      startDate,
      endDate,
      user.employeeId
    );
  }
  return [...empSummaries].sort((a, b) => a.date.localeCompare(b.date));
}

export function exportBulkDtrExcel(options: BulkDtrExportOptions): BulkDtrExportResult {
  const {
    users,
    targetUsers,
    summaries,
    disputes,
    startDate,
    endDate,
    branchLabel = 'All_Branches',
    layout,
    includeZeroLogEmployees,
  } = options;

  const sortedTargetUsers = [...targetUsers].sort((a, b) => {
    const branchA = (a.branch || a.department || '').localeCompare(b.branch || b.department || '');
    if (branchA !== 0) return branchA;
    return (a.name || '').localeCompare(b.name || '');
  });

  const periodLabel =
    startDate && endDate
      ? `${formatDateMDYYYY(startDate)} - ${formatDateMDYYYY(endDate)}`
      : 'All Uploaded Logs';

  const summarySheetRows: Record<string, string | number>[] = [];
  const consolidatedRows: DtrExcelRow[] = [];
  const perEmployeeSheets: Array<{ user: User; rows: DtrExcelRow[] }> = [];

  for (const user of sortedTargetUsers) {
    const userLogs = getLogsForUserInPeriod(user, summaries, startDate, endDate);
    if (!includeZeroLogEmployees && userLogs.length === 0) {
      continue;
    }

    const built = buildDtrExcelRowsForUser(user, userLogs, users, disputes);
    const branchDisplay =
      userLogs.length > 0
        ? resolveSummaryBranch(userLogs[0], users, user)
        : user.branch || user.department || 'Main Branch';

    summarySheetRows.push({
      'Employee ID': user.employeeId,
      'Employee Name': user.name,
      Branch: branchDisplay,
      Department: user.department,
      'Pay Period': periodLabel,
      'Total Records': built.rows.length,
      'Days Worked': built.daysWorked,
      'Absent Days': built.absentDays,
      'Adjusted Days': built.adjustedDays,
      'Total Net Hours': built.totalNetHours.toFixed(1),
      'Total Undertime (Hrs)':
        built.totalUndertimeHours > 0 ? `-${built.totalUndertimeHours.toFixed(1)}h` : '0.0h',
      'Total Overtime (Hrs)':
        built.totalOvertimeHours > 0 ? `+${built.totalOvertimeHours.toFixed(1)}h` : '0.0h',
    });

    if (built.rows.length > 0) {
      consolidatedRows.push(...built.rows);
      if (layout === 'PER_EMPLOYEE') {
        perEmployeeSheets.push({ user, rows: built.rows });
      }
    }
  }

  if (summarySheetRows.length === 0 || (layout === 'CONSOLIDATED' && consolidatedRows.length === 0)) {
    throw new Error('NO_DATA');
  }

  const wb = XLSX.utils.book_new();
  const usedSheetNames = new Set<string>();

  const summarySheet = XLSX.utils.json_to_sheet(summarySheetRows);
  applyDtrColumnWidths(summarySheet, summarySheetRows);
  XLSX.utils.book_append_sheet(
    wb,
    summarySheet,
    makeUniqueSheetName('Employee DTR Summary', usedSheetNames)
  );

  if (consolidatedRows.length > 0) {
    const allLogsSheet = XLSX.utils.json_to_sheet(consolidatedRows);
    applyDtrColumnWidths(allLogsSheet, consolidatedRows);
    XLSX.utils.book_append_sheet(
      wb,
      allLogsSheet,
      makeUniqueSheetName('All DTR Logs', usedSheetNames)
    );
  }

  if (layout === 'PER_EMPLOYEE') {
    for (const item of perEmployeeSheets) {
      const ws = XLSX.utils.json_to_sheet(item.rows);
      applyDtrColumnWidths(ws, item.rows);
      const rawTabName = `${item.user.employeeId}_${(item.user.name || 'Employee').split(' ')[0]}`;
      XLSX.utils.book_append_sheet(wb, ws, makeUniqueSheetName(rawTabName, usedSheetNames));
    }
  }

  const safeBranch = branchLabel.replace(/[^a-zA-Z0-9_-]+/g, '_');
  const rangeSlug = startDate && endDate ? `${startDate}_to_${endDate}` : 'All_Dates';
  const filename = `Bulk_DTR_${safeBranch}_${rangeSlug}.xlsx`;
  XLSX.writeFile(wb, filename);

  return {
    filename,
    employeeCount: summarySheetRows.length,
    rowCount: consolidatedRows.length,
  };
}
