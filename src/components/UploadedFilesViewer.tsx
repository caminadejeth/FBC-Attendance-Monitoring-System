import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AttendanceSummaryDaily,
  DisputeRequest,
  UploadedBiometricFile,
  User,
} from '../types';
import {
  formatDateMDYYYY,
  formatRealtimeTimestamp,
  isPlaceholderBranch,
  resolveSummaryBranch,
} from '../utils/timeFormatters';
import { showExportToast } from '../utils/sweetAlerts';
import {
  AlertTriangle,
  Archive,
  Building2,
  CalendarDays,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderOpen,
  Layers,
  Search,
  UserCheck,
  X,
} from 'lucide-react';

interface UploadedFilesViewerProps {
  users: User[];
  summaries: AttendanceSummaryDaily[];
  disputes?: DisputeRequest[];
}

interface DisplayUploadRecord extends UploadedBiometricFile {
  isLegacyBatch?: boolean;
  batchSummaries: AttendanceSummaryDaily[];
}

interface RawDisplayEntry {
  rowKey: string;
  branch: string;
  sortIndex: number;
  cells: Record<string, string | number>;
  searchText: string;
}

interface BatchRawTable {
  headers: string[];
  rows: RawDisplayEntry[];
  hasExactUploadRows: boolean;
}

const KNOWN_BRANCHES = [
  'YC Main Office',
  'YC Ebloc',
  'YC Ramos',
  'YC Talisay',
  'YC SM Seaside',
  'YC Ayala',
  'YC Banilad',
];

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isUploadedSummaryRecord(s: AttendanceSummaryDaily): boolean {
  if (s.uploadBatchId) return true;
  if (s.rawUploadRows && s.rawUploadRows.length > 0) return true;
  // Exclude manually created adjustment-only or CTO-only rows that have no biometric machine punches
  if (
    (s.id.startsWith('summary-adj-') || s.id.startsWith('sum-cto-')) &&
    (!s.punches || s.punches.length === 0)
  ) {
    return false;
  }
  return true;
}

function extractTimeFromTimestamp(ts?: string | null): string {
  if (!ts) return '';
  const trimmed = ts.trim();
  if (trimmed.includes(' ')) {
    return trimmed.split(' ')[1] || trimmed;
  }
  return trimmed;
}

function buildBatchRawTable(rec: DisplayUploadRecord, users: User[]): BatchRawTable {
  // Check if exact raw uploaded rows were stored during upload
  const hasExactRaw = rec.batchSummaries.some(
    (s) =>
      (Array.isArray(s.rawUploadRows) && s.rawUploadRows.length > 0) ||
      (Array.isArray(s.uploadExtraRawRows) && s.uploadExtraRawRows.length > 0)
  );

  if (hasExactRaw) {
    const headerSample = rec.batchSummaries.find(
      (s) => Array.isArray(s.uploadRawHeaders) && s.uploadRawHeaders.length > 0
    );
    const headerSet = new Set<string>(headerSample?.uploadRawHeaders || []);
    const collected: Array<{
      rawRow: Record<string, string | number>;
      branch: string;
      fallbackOrder: number;
      rowKey: string;
    }> = [];

    let fallbackOrder = 0;
    for (const s of rec.batchSummaries) {
      const branch = resolveSummaryBranch(s, users);
      const pushRow = (r: Record<string, string | number>, suffix: string) => {
        Object.keys(r).forEach((k) => {
          if (!k.startsWith('__')) headerSet.add(k);
        });
        collected.push({
          rawRow: r,
          branch,
          fallbackOrder: fallbackOrder++,
          rowKey: `${s.id}-${suffix}`,
        });
      };

      (s.rawUploadRows || []).forEach((r, idx) => pushRow(r, `r-${idx}`));
      (s.uploadExtraRawRows || []).forEach((r, idx) => pushRow(r, `ex-${idx}`));
    }

    collected.sort((a, b) => {
      const idxA =
        typeof a.rawRow.__idx === 'number' ? a.rawRow.__idx : a.fallbackOrder;
      const idxB =
        typeof b.rawRow.__idx === 'number' ? b.rawRow.__idx : b.fallbackOrder;
      return idxA - idxB;
    });

    const headers = Array.from(headerSet);
    const rows: RawDisplayEntry[] = collected.map((item, pos) => {
      const cells: Record<string, string | number> = {};
      const searchParts: string[] = [item.branch];
      for (const h of headers) {
        const val = item.rawRow[h];
        const cleanVal = val === undefined || val === null ? '' : val;
        cells[h] = cleanVal;
        if (cleanVal !== '') searchParts.push(String(cleanVal));
      }
      return {
        rowKey: `${item.rowKey}-${pos}`,
        branch: item.branch,
        sortIndex: pos,
        cells,
        searchText: searchParts.join(' ').toLowerCase(),
      };
    });

    return { headers, rows, hasExactUploadRows: true };
  }

  // Fallback for historical/legacy batches uploaded prior to raw-row persistence:
  // Reconstruct strictly from raw untouched biometric punches (never apply time adjustments).
  const isDat = rec.fileFormat === 'DAT' || rec.fileFormat === 'TXT';
  if (isDat) {
    const headers = [
      'Employee ID',
      'Name',
      'Branch',
      'Date',
      'Time',
      'Punch Code',
      'Punch Type',
      'Device ID',
    ];
    const rows: RawDisplayEntry[] = [];
    let counter = 0;

    for (const s of rec.batchSummaries) {
      const branch = resolveSummaryBranch(s, users);
      const punches = [...(s.punches || [])].sort((a, b) =>
        (a.timestamp || '').localeCompare(b.timestamp || '')
      );

      if (punches.length > 0) {
        for (const p of punches) {
          const [pDate = s.date, pTime = ''] = (p.timestamp || '').split(' ');
          const code =
            p.type === 'IN'
              ? '0'
              : p.type === 'OUT'
              ? '1'
              : p.type === 'BREAK_OUT'
              ? '2'
              : '3';
          const cells: Record<string, string | number> = {
            'Employee ID': s.employeeId,
            Name: s.employeeName,
            Branch: branch,
            Date: pDate,
            Time: pTime,
            'Punch Code': code,
            'Punch Type': p.type,
            'Device ID': p.deviceId || 'ZKTeco-DAT-OldModel',
          };
          rows.push({
            rowKey: `${s.id}-p-${counter}`,
            branch,
            sortIndex: counter++,
            cells,
            searchText: `${s.employeeId} ${s.employeeName} ${branch} ${pDate} ${pTime} ${p.type}`.toLowerCase(),
          });
        }
      } else if (!s.isAdjusted) {
        const rawSlots: Array<{ time?: string | null; code: string; type: string }> = [
          { time: s.firstIn, code: '0', type: 'IN' },
          { time: s.breakOut, code: '2', type: 'BREAK_OUT' },
          { time: s.breakIn, code: '3', type: 'BREAK_IN' },
          { time: s.lastOut, code: '1', type: 'OUT' },
        ];
        for (const slot of rawSlots) {
          if (!slot.time) continue;
          const timeStr = extractTimeFromTimestamp(slot.time);
          const cells: Record<string, string | number> = {
            'Employee ID': s.employeeId,
            Name: s.employeeName,
            Branch: branch,
            Date: s.date,
            Time: timeStr,
            'Punch Code': slot.code,
            'Punch Type': slot.type,
            'Device ID': 'ZKTeco-DAT-OldModel',
          };
          rows.push({
            rowKey: `${s.id}-slot-${counter}`,
            branch,
            sortIndex: counter++,
            cells,
            searchText: `${s.employeeId} ${s.employeeName} ${branch} ${s.date} ${timeStr} ${slot.type}`.toLowerCase(),
          });
        }
      }
    }

    return { headers, rows, hasExactUploadRows: false };
  }

  // Historical Excel batch fallback (raw punches only, unadjusted)
  const headers = [
    'Employee ID',
    'First Name',
    'Branch',
    'Date',
    'Weekday',
    'Clock In',
    'Break Out',
    'Break In',
    'Clock Out',
  ];
  const rows: RawDisplayEntry[] = [];

  rec.batchSummaries.forEach((s, idx) => {
    const branch = resolveSummaryBranch(s, users);
    const punches = [...(s.punches || [])].sort((a, b) =>
      (a.timestamp || '').localeCompare(b.timestamp || '')
    );

    const inPunch = punches.find((p) => p.type === 'IN');
    const breakOutPunch = punches.find((p) => p.type === 'BREAK_OUT');
    const breakInPunch = punches.find((p) => p.type === 'BREAK_IN');
    const outPunches = punches.filter((p) => p.type === 'OUT');
    const outPunch = outPunches.length > 0 ? outPunches[outPunches.length - 1] : undefined;

    const rawIn = inPunch
      ? extractTimeFromTimestamp(inPunch.timestamp)
      : !s.isAdjusted
      ? extractTimeFromTimestamp(s.firstIn)
      : '';
    const rawBreakOut = breakOutPunch
      ? extractTimeFromTimestamp(breakOutPunch.timestamp)
      : !s.isAdjusted
      ? extractTimeFromTimestamp(s.breakOut)
      : '';
    const rawBreakIn = breakInPunch
      ? extractTimeFromTimestamp(breakInPunch.timestamp)
      : !s.isAdjusted
      ? extractTimeFromTimestamp(s.breakIn)
      : '';
    const rawOut = outPunch
      ? extractTimeFromTimestamp(outPunch.timestamp)
      : !s.isAdjusted
      ? extractTimeFromTimestamp(s.lastOut)
      : '';

    const cells: Record<string, string | number> = {
      'Employee ID': s.employeeId,
      'First Name': s.employeeName,
      Branch: branch,
      Date: s.date,
      Weekday: s.weekday || '',
      'Clock In': rawIn || '--',
      'Break Out': rawBreakOut || '--',
      'Break In': rawBreakIn || '--',
      'Clock Out': rawOut || '--',
    };

    rows.push({
      rowKey: `${s.id}-leg-${idx}`,
      branch,
      sortIndex: idx,
      cells,
      searchText: `${s.employeeId} ${s.employeeName} ${branch} ${s.date} ${rawIn} ${rawOut}`.toLowerCase(),
    });
  });

  return { headers, rows, hasExactUploadRows: false };
}

function buildWorksheetFromRawRows(
  headers: string[],
  entries: RawDisplayEntry[]
): XLSX.WorkSheet {
  const rowObjects = entries.map((e) => e.cells);
  const ws = XLSX.utils.json_to_sheet(rowObjects, { header: headers });
  ws['!cols'] = headers.map((hdr) => {
    let maxLen = hdr.length;
    for (const entry of entries.slice(0, 200)) {
      const valStr = String(entry.cells[hdr] ?? '');
      if (valStr.length > maxLen) maxLen = valStr.length;
    }
    return { wch: Math.min(44, Math.max(10, maxLen + 3)) };
  });
  return ws;
}

function makeUniqueExcelSheetName(
  rec: DisplayUploadRecord,
  usedNamesLower: Set<string>,
  batchIdx: number
): string {
  const rawBase = rec.isLegacyBatch
    ? `${rec.branch}_${rec.dateStart || 'Logs'}`
    : rec.fileName.replace(/\.[^/.]+$/, '');
  const sanitized = rawBase
    .replace(/[\\/?*\[\]:]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || `Upload_${batchIdx + 1}`;

  let candidate = sanitized.slice(0, 31);
  if (!usedNamesLower.has(candidate.toLowerCase())) {
    usedNamesLower.add(candidate.toLowerCase());
    return candidate;
  }

  // Try disambiguating with short branch name first
  const branchShort = (rec.branch || '')
    .replace(/^YC\s+/i, '')
    .replace(/[\\/?*\[\]:\s]+/g, '')
    .slice(0, 8);
  if (branchShort && !candidate.toLowerCase().includes(branchShort.toLowerCase())) {
    const withBranch = `${sanitized.slice(0, 31 - branchShort.length - 1)}_${branchShort}`;
    if (!usedNamesLower.has(withBranch.toLowerCase())) {
      usedNamesLower.add(withBranch.toLowerCase());
      return withBranch;
    }
  }

  let seq = 2;
  while (seq < 1000) {
    const suffix = `_${seq}`;
    const trimmed = sanitized.slice(0, 31 - suffix.length) + suffix;
    if (!usedNamesLower.has(trimmed.toLowerCase())) {
      usedNamesLower.add(trimmed.toLowerCase());
      return trimmed;
    }
    seq++;
  }

  const fallback = `Sheet_${batchIdx + 1}`.slice(0, 31);
  usedNamesLower.add(fallback.toLowerCase());
  return fallback;
}

export const UploadedFilesViewer: React.FC<UploadedFilesViewerProps> = ({
  users,
  summaries,
}) => {
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [formatFilter, setFormatFilter] = useState<'ALL' | 'EXCEL' | 'DAT'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);

  // Detail modal filters
  const [detailBranchFilter, setDetailBranchFilter] = useState<string>('ALL');
  const [detailSearch, setDetailSearch] = useState<string>('');

  // Group uploaded AttendanceSummaryDaily logs into tracked upload batches & historical batches
  const allUploadRecords = useMemo<DisplayUploadRecord[]>(() => {
    const trackedGroups = new Map<string, AttendanceSummaryDaily[]>();
    const legacyGroups = new Map<string, AttendanceSummaryDaily[]>();

    for (const s of summaries) {
      if (!isUploadedSummaryRecord(s)) continue;

      if (s.uploadBatchId) {
        const list = trackedGroups.get(s.uploadBatchId) || [];
        list.push(s);
        trackedGroups.set(s.uploadBatchId, list);
      } else {
        const resolvedBranch = resolveSummaryBranch(s, users);
        const isDat = (s.punches || []).some((p) => p.deviceId === 'ZKTeco-DAT-OldModel');
        const formatTag = isDat ? 'DAT' : 'XLS';
        const uploaderKey = s.uploadedByUserId || 'legacy';
        const key = `${resolvedBranch}__${formatTag}__${uploaderKey}`;
        const list = legacyGroups.get(key) || [];
        list.push(s);
        legacyGroups.set(key, list);
      }
    }

    const records: DisplayUploadRecord[] = [];

    for (const [batchId, group] of trackedGroups.entries()) {
      const sorted = [...group].sort((a, b) => {
        if ((a.date || '') !== (b.date || '')) return (a.date || '').localeCompare(b.date || '');
        return (a.employeeId || '').localeCompare(b.employeeId || '');
      });
      const sample = sorted.find((x) => Boolean(x.uploadedFileName)) || sorted[0];
      const branchesSet = new Set<string>();
      for (const item of sorted) {
        const b = resolveSummaryBranch(item, users);
        if (b && !isPlaceholderBranch(b)) branchesSet.add(b);
      }
      const branches = Array.from(branchesSet).sort((a, b) => a.localeCompare(b));
      const primaryBranch =
        branches.length === 1
          ? branches[0]
          : branches.length > 1
          ? 'Multiple Branches'
          : 'Main Branch';

      const uploader = sample.uploadedByUserId
        ? users.find((u) => u.id === sample.uploadedByUserId)
        : undefined;
      const isDat =
        sample.uploadedFileFormat === 'DAT' ||
        sample.uploadedFileFormat === 'TXT' ||
        (sample.punches || []).some((p) => p.deviceId === 'ZKTeco-DAT-OldModel');
      const fileFormat = sample.uploadedFileFormat || (isDat ? 'DAT' : 'XLS');
      const empCount = new Set(sorted.map((item) => item.employeeId)).size;
      const punchesCount =
        typeof sample.uploadCleanedPunchesCount === 'number' &&
        sample.uploadCleanedPunchesCount > 0
          ? sample.uploadCleanedPunchesCount
          : sorted.reduce((acc, item) => acc + (item.punches?.length || 0), 0);

      const savedRawCount = sorted.reduce(
        (acc, item) =>
          acc +
          (item.rawUploadRows?.length || 0) +
          (item.uploadExtraRawRows?.length || 0),
        0
      );

      records.push({
        id: batchId,
        fileName:
          sample.uploadedFileName ||
          `${primaryBranch.replace(/\s+/g, '_')}_${sorted[0]?.date || 'Batch'}.${fileFormat.toLowerCase()}`,
        fileFormat,
        fileSizeBytes: Number(sample.uploadedFileSizeBytes) || 0,
        uploadedAt: sample.uploadedAt || `${sorted[sorted.length - 1]?.date || ''}T12:00:00.000Z`,
        uploadedByUserId: sample.uploadedByUserId,
        uploadedByName: sample.uploadedByName || uploader?.name || 'System Upload',
        uploadedByRole: sample.uploadedByRole || uploader?.role || 'BRANCH_MANAGER',
        branch: primaryBranch,
        branches: branches.length > 0 ? branches : [primaryBranch],
        rawRowsCount: Number(sample.uploadRawRowsCount) || savedRawCount || sorted.length,
        cleanedPunchesCount: punchesCount,
        summariesCount: sorted.length,
        employeeCount: empCount,
        dateStart: sorted[0]?.date,
        dateEnd: sorted[sorted.length - 1]?.date,
        warnings: sample.uploadWarnings || [],
        summaryIds: sorted.map((item) => item.id),
        isLegacyBatch: false,
        batchSummaries: sorted,
      });
    }

    for (const [key, group] of legacyGroups.entries()) {
      const sorted = [...group].sort((a, b) => {
        if ((a.date || '') !== (b.date || '')) return (a.date || '').localeCompare(b.date || '');
        return (a.employeeId || '').localeCompare(b.employeeId || '');
      });
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const branch = resolveSummaryBranch(first, users);
      const isDat = (first.punches || []).some((p) => p.deviceId === 'ZKTeco-DAT-OldModel');
      const uploader = first.uploadedByUserId
        ? users.find((u) => u.id === first.uploadedByUserId)
        : undefined;
      const empCount = new Set(sorted.map((item) => item.employeeId)).size;
      const punchesCount = sorted.reduce((acc, item) => acc + (item.punches?.length || 0), 0);

      records.push({
        id: `legacy-${key}`,
        fileName: `${branch.replace(/\s+/g, '_')}_Uploaded_Logs_${first.date || 'All'}${
          last.date && last.date !== first.date ? `_to_${last.date}` : ''
        }.${isDat ? 'dat' : 'xls'}`,
        fileFormat: isDat ? 'DAT' : 'XLS',
        fileSizeBytes: 0,
        uploadedAt: first.uploadedAt || (last.date ? `${last.date}T12:00:00.000Z` : ''),
        uploadedByUserId: first.uploadedByUserId,
        uploadedByName: uploader?.name || 'Branch Upload',
        uploadedByRole: uploader?.role || 'BRANCH_MANAGER',
        branch,
        branches: [branch],
        rawRowsCount: isDat ? punchesCount || sorted.length : sorted.length,
        cleanedPunchesCount: punchesCount,
        summariesCount: sorted.length,
        employeeCount: empCount,
        dateStart: first.date,
        dateEnd: last.date,
        warnings: [],
        summaryIds: sorted.map((item) => item.id),
        isLegacyBatch: true,
        batchSummaries: sorted,
      });
    }

    return records.sort((a, b) => {
      if (Boolean(a.isLegacyBatch) !== Boolean(b.isLegacyBatch)) {
        return a.isLegacyBatch ? 1 : -1;
      }
      const timeA = new Date(a.uploadedAt || 0).getTime();
      const timeB = new Date(b.uploadedAt || 0).getTime();
      return timeB - timeA;
    });
  }, [summaries, users]);

  const branchOptions = useMemo(() => {
    const set = new Set<string>(KNOWN_BRANCHES);
    for (const rec of allUploadRecords) {
      if (rec.branch && rec.branch !== 'Multiple Branches' && !isPlaceholderBranch(rec.branch)) {
        set.add(rec.branch);
      }
      for (const b of rec.branches || []) {
        if (b && b !== 'Multiple Branches' && !isPlaceholderBranch(b)) {
          set.add(b);
        }
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allUploadRecords]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allUploadRecords.filter((rec) => {
      const matchesBranch =
        branchFilter === 'ALL' ||
        rec.branch === branchFilter ||
        (rec.branches || []).includes(branchFilter);

      const isExcel = rec.fileFormat === 'XLS' || rec.fileFormat === 'XLSX';
      const isDat = rec.fileFormat === 'DAT' || rec.fileFormat === 'TXT';
      const matchesFormat =
        formatFilter === 'ALL' ||
        (formatFilter === 'EXCEL' && isExcel) ||
        (formatFilter === 'DAT' && isDat);

      if (!matchesBranch || !matchesFormat) return false;
      if (!q) return true;

      if (
        rec.fileName.toLowerCase().includes(q) ||
        rec.uploadedByName.toLowerCase().includes(q) ||
        rec.branch.toLowerCase().includes(q) ||
        (rec.branches || []).some((b) => b.toLowerCase().includes(q)) ||
        (rec.dateStart || '').includes(q) ||
        (rec.dateEnd || '').includes(q)
      ) {
        return true;
      }

      return rec.batchSummaries.some(
        (l) =>
          (l.employeeName || '').toLowerCase().includes(q) ||
          (l.employeeId || '').toLowerCase().includes(q)
      );
    });
  }, [allUploadRecords, branchFilter, formatFilter, searchQuery]);

  const selectedFile = useMemo(
    () => allUploadRecords.find((r) => r.id === selectedBatchId) || null,
    [allUploadRecords, selectedBatchId]
  );

  const totalRawRowsCovered = useMemo(
    () => filteredFiles.reduce((acc, rec) => acc + (rec.rawRowsCount || rec.summariesCount), 0),
    [filteredFiles]
  );

  const uniqueActiveBranchesCount = useMemo(() => {
    const s = new Set<string>();
    for (const rec of filteredFiles) {
      for (const b of rec.branches || []) {
        if (b && b !== 'Multiple Branches' && !isPlaceholderBranch(b)) {
          s.add(b);
        }
      }
    }
    return s.size;
  }, [filteredFiles]);

  const handleOpenDetails = (rec: DisplayUploadRecord) => {
    setSelectedBatchId(rec.id);
    setDetailBranchFilter(branchFilter !== 'ALL' ? branchFilter : 'ALL');
    setDetailSearch('');
  };

  const selectedRawTable = useMemo<BatchRawTable>(() => {
    if (!selectedFile) {
      return { headers: [], rows: [], hasExactUploadRows: false };
    }
    return buildBatchRawTable(selectedFile, users);
  }, [selectedFile, users]);

  const selectedFileBranchOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of selectedRawTable.rows) {
      if (row.branch) set.add(row.branch);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [selectedRawTable]);

  const filteredDetailRawRows = useMemo(() => {
    const q = detailSearch.trim().toLowerCase();
    return selectedRawTable.rows.filter((entry) => {
      const matchBranch =
        detailBranchFilter === 'ALL' || entry.branch === detailBranchFilter;
      const matchQuery = !q || entry.searchText.includes(q);
      return matchBranch && matchQuery;
    });
  }, [selectedRawTable, detailBranchFilter, detailSearch]);

  // Single Uploaded File Raw Excel Export (either full batch or filtered modal rows)
  const handleExportSingleFileExcel = (
    rec: DisplayUploadRecord,
    overrideTable?: { headers: string[]; rows: RawDisplayEntry[] }
  ) => {
    const rawTable = overrideTable || buildBatchRawTable(rec, users);
    if (rawTable.rows.length === 0) return;

    const ws = buildWorksheetFromRawRows(rawTable.headers, rawTable.rows);
    const wb = XLSX.utils.book_new();
    const usedNames = new Set<string>();
    const sheetName = makeUniqueExcelSheetName(rec, usedNames, 0);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    const baseName = rec.fileName.replace(/\.[^/.]+$/, '');
    const outName = `${baseName}_RAW_Logs.xlsx`;
    XLSX.writeFile(wb, outName);
    showExportToast(outName);
  };

  // Bulk Export ALL Uploaded Files as Separate Sheets in One Workbook
  const handleBulkExportAllSheets = () => {
    if (filteredFiles.length === 0) return;

    const wb = XLSX.utils.book_new();
    const usedSheetNames = new Set<string>();
    let sheetsAdded = 0;

    filteredFiles.forEach((rec, idx) => {
      const rawTable = buildBatchRawTable(rec, users);
      const rowsForSheet =
        branchFilter !== 'ALL'
          ? rawTable.rows.filter((r) => r.branch === branchFilter)
          : rawTable.rows;

      if (rowsForSheet.length === 0) return;

      const sheetName = makeUniqueExcelSheetName(rec, usedSheetNames, idx);
      const ws = buildWorksheetFromRawRows(rawTable.headers, rowsForSheet);
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
      sheetsAdded++;
    });

    if (sheetsAdded === 0) return;

    const branchTag =
      branchFilter === 'ALL'
        ? 'All_Branches'
        : branchFilter.replace(/[^a-zA-Z0-9]+/g, '_');
    const dateTag = new Date().toISOString().slice(0, 10);
    const outName = `FBC_Uploaded_Raw_Logs_${branchTag}_${dateTag}.xlsx`;
    XLSX.writeFile(wb, outName);
    showExportToast(outName);
  };

  const showBranchColumnSeparately =
    selectedRawTable.headers.length > 0 &&
    !selectedRawTable.headers.some((h) => h.trim().toLowerCase() === 'branch');

  return (
    <div className="space-y-6 animate-in fade-in">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-zinc-950 via-zinc-900 to-zinc-950 rounded-2xl border-2 border-amber-400 p-6 text-white shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-amber-400 text-zinc-950">
              <FolderOpen className="w-3.5 h-3.5" /> Raw Biometric File Archive
            </span>
            <span className="text-[11px] font-mono text-zinc-400">
              .XLS • .XLSX • .DAT • .TXT (Unadjusted Source Logs)
            </span>
          </div>
          <h2 className="text-xl font-black uppercase tracking-tight text-white">
            Uploaded Biometric Files &amp; Raw Logs
          </h2>
          <p className="text-xs text-zinc-300 max-w-2xl">
            View raw biometric logs exactly as uploaded per branch before any time adjustments, export individual files to Excel, or bulk export all uploaded files into separate sheets.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-stretch sm:items-center gap-3 shrink-0">
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-zinc-900/90 border border-amber-400/30 rounded-xl px-3 py-2 text-center">
              <div className="text-base font-black text-amber-400 font-mono tabular-nums">
                {filteredFiles.length}
              </div>
              <div className="text-[9px] font-bold uppercase text-zinc-400">Files</div>
            </div>
            <div className="bg-zinc-900/90 border border-amber-400/30 rounded-xl px-3 py-2 text-center">
              <div className="text-base font-black text-white font-mono tabular-nums">
                {totalRawRowsCovered}
              </div>
              <div className="text-[9px] font-bold uppercase text-zinc-400">Raw Rows</div>
            </div>
            <div className="bg-zinc-900/90 border border-amber-400/30 rounded-xl px-3 py-2 text-center">
              <div className="text-base font-black text-emerald-400 font-mono tabular-nums">
                {uniqueActiveBranchesCount}
              </div>
              <div className="text-[9px] font-bold uppercase text-zinc-400">Branches</div>
            </div>
          </div>

          <button
            id="btn-bulk-export-uploaded-sheets"
            type="button"
            onClick={handleBulkExportAllSheets}
            disabled={filteredFiles.length === 0}
            className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-zinc-950 font-black text-xs uppercase tracking-wider border border-zinc-950 shadow-md cursor-pointer transition-colors whitespace-nowrap"
            title="Export every uploaded biometric file as its own separate worksheet inside one Excel workbook"
          >
            <Layers className="w-4 h-4 shrink-0" />
            <span>
              Bulk Export All ({filteredFiles.length} Sheet{filteredFiles.length === 1 ? '' : 's'})
            </span>
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white rounded-2xl border border-[#D3D8C8] p-4 shadow-xs space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          {/* Branch Filter */}
          <div className="md:col-span-4 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#656D4A] shrink-0" />
            <select
              id="select-uploaded-files-branch-filter"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-bold text-gray-800 bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Branches ({allUploadRecords.length} files)</option>
              {branchOptions.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          {/* Search Input */}
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              id="input-uploaded-files-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search filename, uploader, branch, or employee..."
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-xl text-xs font-medium text-gray-900 bg-zinc-50 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
            />
          </div>

          {/* Format Filter */}
          <div className="md:col-span-3 flex items-center gap-1 bg-zinc-100 p-1 rounded-xl border border-zinc-200">
            {(
              [
                { id: 'ALL', label: 'All Files' },
                { id: 'EXCEL', label: '.XLS / .XLSX' },
                { id: 'DAT', label: '.DAT / .TXT' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFormatFilter(opt.id)}
                className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-extrabold transition-colors cursor-pointer whitespace-nowrap ${
                  formatFilter === opt.id
                    ? 'bg-zinc-900 text-amber-400 shadow-2xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Uploaded Files Table & Mobile Cards */}
      <div className="bg-white rounded-2xl border border-[#D3D8C8] p-4 sm:p-5 shadow-xs space-y-4">
        {filteredFiles.length === 0 ? (
          <div className="p-12 text-center bg-zinc-50 rounded-2xl border border-dashed border-zinc-300 space-y-2">
            <Archive className="w-10 h-10 text-zinc-400 mx-auto" />
            <p className="text-sm font-bold text-zinc-700">No Uploaded Files Match Selected Filters</p>
            <p className="text-xs text-zinc-500">
              Try selecting &quot;All Branches&quot; or upload a ZKTeco .XLS / .DAT attendance file to track raw files here.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden space-y-3">
              {filteredFiles.map((rec) => {
                const isDat = rec.fileFormat === 'DAT' || rec.fileFormat === 'TXT';
                return (
                  <div
                    key={`mob-upl-${rec.id}`}
                    className="rounded-xl border border-zinc-200 bg-white p-3.5 space-y-2.5 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-black border ${
                              isDat
                                ? 'bg-amber-100 text-amber-950 border-amber-300'
                                : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                            }`}
                          >
                            RAW .{rec.fileFormat}
                          </span>
                          {rec.isLegacyBatch && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200">
                              Historical Batch
                            </span>
                          )}
                        </div>
                        <div className="font-bold text-xs text-zinc-950 truncate mt-1">
                          {rec.fileName}
                        </div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">
                          {rec.uploadedByName} ({rec.uploadedByRole})
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-900 shrink-0">
                        {rec.branch}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-center text-[11px] font-mono bg-zinc-50 p-2 rounded-lg border border-zinc-200">
                      <div>
                        <span className="block text-[9px] font-sans uppercase text-zinc-500">Employees</span>
                        <span className="font-bold text-zinc-900">{rec.employeeCount}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] font-sans uppercase text-zinc-500">Raw Rows</span>
                        <span className="font-bold text-zinc-900">{rec.rawRowsCount}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] font-sans uppercase text-zinc-500">Punches</span>
                        <span className="font-bold text-zinc-900">{rec.cleanedPunchesCount}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500 pt-1 border-t border-zinc-100">
                      <span className="font-mono">
                        {rec.dateStart
                          ? `${formatDateMDYYYY(rec.dateStart)} – ${formatDateMDYYYY(rec.dateEnd || rec.dateStart)}`
                          : '—'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleExportSingleFileExcel(rec)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold cursor-pointer"
                        >
                          <Download className="w-3 h-3" /> Excel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenDetails(rec)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-amber-400 text-[11px] font-black cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" /> View Raw
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto border border-zinc-200 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F7F8F5] text-[#4A543E] font-bold uppercase tracking-wider border-b border-zinc-200 text-[11px]">
                  <tr>
                    <th className="px-3 py-2.5">Uploaded File &amp; Format</th>
                    <th className="px-3 py-2.5">Branch(es)</th>
                    <th className="px-3 py-2.5">Uploaded By</th>
                    <th className="px-3 py-2.5">Uploaded At</th>
                    <th className="px-3 py-2.5">Coverage Dates</th>
                    <th className="px-3 py-2.5 text-center">Employees</th>
                    <th className="px-3 py-2.5 text-center">Raw Rows</th>
                    <th className="px-3 py-2.5 text-center">Punches</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 font-medium">
                  {filteredFiles.map((rec) => {
                    const isDat = rec.fileFormat === 'DAT' || rec.fileFormat === 'TXT';
                    return (
                      <tr key={rec.id} className="hover:bg-amber-50/40 transition-colors">
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            {isDat ? (
                              <FileText className="w-4 h-4 text-amber-600 shrink-0" />
                            ) : (
                              <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="font-bold text-zinc-950 truncate max-w-[260px]" title={rec.fileName}>
                                {rec.fileName}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-black border ${
                                    isDat
                                      ? 'bg-amber-100 text-amber-950 border-amber-300'
                                      : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                  }`}
                                >
                                  RAW .{rec.fileFormat}
                                </span>
                                {rec.fileSizeBytes > 0 && (
                                  <span className="text-[10px] font-mono text-zinc-500">
                                    {formatFileSize(rec.fileSizeBytes)}
                                  </span>
                                )}
                                {rec.isLegacyBatch && (
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200">
                                    Historical Batch
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1 max-w-[180px]">
                            {(rec.branches && rec.branches.length > 0 ? rec.branches : [rec.branch]).map((b) => (
                              <span
                                key={b}
                                className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-900 whitespace-nowrap"
                              >
                                {b}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-bold text-zinc-900">{rec.uploadedByName}</div>
                          <div className="text-[10px] text-zinc-500 font-semibold">{rec.uploadedByRole}</div>
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-zinc-700 whitespace-nowrap">
                          {rec.isLegacyBatch || !rec.uploadedAt
                            ? 'Historical'
                            : formatRealtimeTimestamp(rec.uploadedAt)}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-zinc-800 whitespace-nowrap">
                          {rec.dateStart
                            ? rec.dateEnd && rec.dateEnd !== rec.dateStart
                              ? `${formatDateMDYYYY(rec.dateStart)} – ${formatDateMDYYYY(rec.dateEnd)}`
                              : formatDateMDYYYY(rec.dateStart)
                            : '—'}
                        </td>
                        <td className="px-3 py-3 text-center font-mono font-bold text-zinc-900">
                          {rec.employeeCount}
                        </td>
                        <td className="px-3 py-3 text-center font-mono font-bold text-[#2C3524]">
                          {rec.rawRowsCount}
                        </td>
                        <td className="px-3 py-3 text-center font-mono text-zinc-600">
                          {rec.cleanedPunchesCount}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleExportSingleFileExcel(rec)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold transition-colors cursor-pointer"
                              title="Export raw logs from this uploaded file to Excel"
                            >
                              <Download className="w-3.5 h-3.5" /> Export Excel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenDetails(rec)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-amber-400 text-[11px] font-black transition-colors cursor-pointer shadow-2xs"
                            >
                              <Eye className="w-3.5 h-3.5" /> View Raw Logs
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Raw Uploaded File Details Modal */}
      {selectedFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/75 backdrop-blur-xs p-3 sm:p-6 animate-in fade-in">
          <div className="bg-white rounded-2xl border-2 border-zinc-950 shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="bg-zinc-950 text-white px-5 py-4 border-b-2 border-amber-400 flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-amber-400 text-zinc-950">
                    RAW .{selectedFile.fileFormat}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-zinc-800 text-emerald-300 border border-emerald-500/40">
                    As Uploaded (Unadjusted)
                  </span>
                  <h3 className="text-sm sm:text-base font-black text-white truncate">
                    {selectedFile.fileName}
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-300">
                  <span className="inline-flex items-center gap-1">
                    <UserCheck className="w-3.5 h-3.5 text-amber-400" />
                    {selectedFile.uploadedByName} ({selectedFile.uploadedByRole})
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    {selectedFile.isLegacyBatch || !selectedFile.uploadedAt
                      ? 'Historical Batch'
                      : formatRealtimeTimestamp(selectedFile.uploadedAt)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CalendarDays className="w-3.5 h-3.5 text-amber-400" />
                    {selectedFile.dateStart
                      ? `${formatDateMDYYYY(selectedFile.dateStart)} – ${formatDateMDYYYY(
                          selectedFile.dateEnd || selectedFile.dateStart
                        )}`
                      : 'N/A'}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    Raw Rows: <strong>{selectedRawTable.rows.length}</strong> • Punches:{' '}
                    <strong>{selectedFile.cleanedPunchesCount}</strong>
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  id="btn-export-raw-file-details-excel"
                  type="button"
                  onClick={() =>
                    handleExportSingleFileExcel(selectedFile, {
                      headers: selectedRawTable.headers,
                      rows: filteredDetailRawRows,
                    })
                  }
                  disabled={filteredDetailRawRows.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-zinc-950 text-xs font-black cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBatchId(null)}
                  className="p-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white cursor-pointer"
                  aria-label="Close File Details"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Source data note */}
            {!selectedRawTable.hasExactUploadRows && (
              <div className="bg-zinc-100 border-b border-zinc-200 px-5 py-2 text-[11px] text-zinc-700 shrink-0">
                Historical upload reconstructed directly from raw unadjusted machine punches (no post-upload time adjustments applied).
              </div>
            )}

            {/* Warnings banner if file had parser notices */}
            {selectedFile.warnings && selectedFile.warnings.length > 0 && (
              <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 text-xs text-amber-950 flex items-start gap-2 shrink-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <span className="font-bold">Upload Notice:</span>{' '}
                  <span>{selectedFile.warnings.join(' • ')}</span>
                </div>
              </div>
            )}

            {/* Modal Filters Bar */}
            <div className="bg-zinc-50 border-b border-zinc-200 px-5 py-3 grid grid-cols-1 sm:grid-cols-2 gap-3 shrink-0">
              <div className="flex items-center gap-2">
                <Filter className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                <select
                  value={detailBranchFilter}
                  onChange={(e) => setDetailBranchFilter(e.target.value)}
                  className="w-full px-3 py-1.5 border border-zinc-300 rounded-xl text-xs font-bold text-zinc-800 bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none cursor-pointer"
                >
                  <option value="ALL">All Branches ({selectedRawTable.rows.length} rows)</option>
                  {selectedFileBranchOptions.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={detailSearch}
                  onChange={(e) => setDetailSearch(e.target.value)}
                  placeholder="Search raw rows (employee ID, name, date, time, punch)..."
                  className="w-full pl-8 pr-3 py-1.5 border border-zinc-300 rounded-xl text-xs font-medium bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Raw Logs Table Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              {filteredDetailRawRows.length === 0 ? (
                <div className="p-10 text-center text-xs text-zinc-500 border border-dashed border-zinc-300 rounded-xl bg-zinc-50">
                  No raw log entries match the selected branch or search filter inside this file.
                </div>
              ) : (
                <div className="overflow-x-auto border border-zinc-200 rounded-xl">
                  <table className="w-full text-left text-xs min-w-[800px]">
                    <thead className="bg-[#F7F8F5] text-[#4A543E] font-bold uppercase tracking-wider border-b border-zinc-200 text-[10px] sticky top-0">
                      <tr>
                        <th className="px-2.5 py-2 text-zinc-500 w-10">#</th>
                        {showBranchColumnSeparately && (
                          <th className="px-2.5 py-2 whitespace-nowrap">Branch</th>
                        )}
                        {selectedRawTable.headers.map((hdr) => (
                          <th key={hdr} className="px-2.5 py-2 whitespace-nowrap">
                            {hdr}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 font-medium">
                      {filteredDetailRawRows.map((entry, idx) => (
                        <tr key={entry.rowKey} className="hover:bg-amber-50/40">
                          <td className="px-2.5 py-2 font-mono text-[10px] text-zinc-400">
                            {idx + 1}
                          </td>
                          {showBranchColumnSeparately && (
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-900">
                                {entry.branch}
                              </span>
                            </td>
                          )}
                          {selectedRawTable.headers.map((hdr) => {
                            const val = entry.cells[hdr];
                            const display =
                              val === undefined || val === null || val === '' ? '—' : String(val);
                            return (
                              <td
                                key={`${entry.rowKey}-${hdr}`}
                                className="px-2.5 py-2 font-mono text-[11px] text-zinc-800 whitespace-nowrap"
                              >
                                {display}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="bg-zinc-50 border-t border-zinc-200 px-5 py-3 flex items-center justify-between text-xs text-zinc-600 shrink-0">
              <span>
                Showing <strong>{filteredDetailRawRows.length}</strong> of{' '}
                <strong>{selectedRawTable.rows.length}</strong> raw uploaded rows
              </span>
              <button
                type="button"
                onClick={() => setSelectedBatchId(null)}
                className="px-4 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white font-bold text-xs cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
