const { formatTimeDisplay, formatDurationMinutes } = require('./time');

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Protect spreadsheets against CSV formula injection
  if (/^[=+\-@]/.test(str) && !/^-\d+(\.\d+)?$/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const bodyLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  return [headerLine, ...bodyLines].join('\r\n') + '\r\n';
}

function buildDetailedAttendanceCsv(records, timezone = 'Asia/Kolkata') {
  const headers = [
    'Date',
    'Staff ID',
    'Staff Name',
    'Joining Date',
    'Check In',
    'Check Out',
    'Arrival Status',
    'Session Status',
    'Total Duration',
    'Regular Hours',
    'Extra Hours (Raw)',
    'Approved Extra Hours',
    'Extra Hours Status',
    'Total Monthly Salary',
    'Hourly Rate',
    'Payable Minutes',
    'Calculated Salary',
    'Advance Paid',
    'Extra Advance Paid',
    'Weekly Pay Date',
    'Monthly Pay Date',
    'Needs Review',
    'Source',
    'Notes',
  ];

  const rows = records.map((r) => [
    r.date,
    r.staffId,
    r.staffName,
    r.joiningDate || '',
    r.checkIn ? formatTimeDisplay(r.checkIn, timezone) : '',
    r.checkOut ? formatTimeDisplay(r.checkOut, timezone) : 'OPEN',
    r.arrivalStatus,
    r.status,
    formatDurationMinutes(r.totalMinutes || 0),
    Number(r.regularHours || 0).toFixed(2),
    Number(r.extraHours || 0).toFixed(2),
    r.approvedExtraHours !== null && r.approvedExtraHours !== undefined
      ? Number(r.approvedExtraHours).toFixed(2)
      : '',
    r.extraHoursStatus || 'none',
    Number(r.monthlySalary || r.monthlyTotalSalary || 0).toFixed(2),
    Number(r.hourlyRate || 0).toFixed(2),
    Math.max(0, Math.floor(Number(r.payableMinutes || 0))),
    Number(r.totalSalary || 0).toFixed(2),
    Number(r.advancePaid || 0).toFixed(2),
    Number(r.extraAdvancePaid || 0).toFixed(2),
    r.weeklyPayDate || '',
    r.monthlyPayDate || '',
    r.needsReview ? 'YES' : 'NO',
    r.source,
    r.notes || '',
  ]);

  return toCsv(headers, rows);
}

function buildSummaryAttendanceCsv(records) {
  const byStaff = new Map();

  for (const r of records) {
    const key = r.staffId;
    if (!byStaff.has(key)) {
      byStaff.set(key, {
        staffId: r.staffId,
        staffName: r.staffName,
        joiningDate: r.joiningDate || '',
        monthlySalary: Number(r.monthlySalary || r.monthlyTotalSalary || 0),
        salaryPerMinute: Number(r.salaryPerMinute || 0),
        weeklyPayDate: r.weeklyPayDate || '',
        monthlyPayDate: r.monthlyPayDate || '',
        totalSessions: 0,
        completedSessions: 0,
        lateCount: 0,
        autoClosedCount: 0,
        needsReviewCount: 0,
        regularMinutes: 0,
        rawExtraHours: 0,
        approvedExtraHours: 0,
        payableMinutes: 0,
        totalSalary: 0,
        totalAdvancePaid: 0,
        totalExtraAdvancePaid: 0,
      });
    }
    const agg = byStaff.get(key);
    if (!agg.monthlySalary && Number(r.monthlySalary || 0) > 0) {
      agg.monthlySalary = Number(r.monthlySalary);
    }
    if (!agg.salaryPerMinute && Number(r.salaryPerMinute || 0) > 0) {
      agg.salaryPerMinute = Number(r.salaryPerMinute);
    }
    if (!agg.joiningDate && r.joiningDate) agg.joiningDate = r.joiningDate;
    if (!agg.weeklyPayDate && r.weeklyPayDate) agg.weeklyPayDate = r.weeklyPayDate;
    if (!agg.monthlyPayDate && r.monthlyPayDate) agg.monthlyPayDate = r.monthlyPayDate;
    agg.totalSessions += 1;
    if (r.status === 'checked_out') agg.completedSessions += 1;
    if (r.arrivalStatus === 'late') agg.lateCount += 1;
    if (r.status === 'auto_closed') agg.autoClosedCount += 1;
    if (r.needsReview) agg.needsReviewCount += 1;
    agg.regularMinutes += Number(r.regularMinutes || 0);
    agg.rawExtraHours += Number(r.extraHours || 0);
    if (
      (r.extraHoursStatus === 'approved' || r.extraHoursStatus === 'adjusted') &&
      r.approvedExtraHours !== null &&
      r.approvedExtraHours !== undefined
    ) {
      agg.approvedExtraHours += Number(r.approvedExtraHours || 0);
    }
    agg.payableMinutes += Number(r.payableMinutes || 0);
    agg.totalSalary += Number(r.totalSalary || 0);
    agg.totalAdvancePaid += Number(r.advancePaid || 0);
    agg.totalExtraAdvancePaid += Number(r.extraAdvancePaid || 0);
  }

  const headers = [
    'Staff ID',
    'Staff Name',
    'Joining Date',
    'Total Monthly Salary',
    'Total Sessions',
    'Completed Sessions',
    'Late Arrivals',
    'Auto-Closed Sessions',
    'Needs Review Count',
    'Total Regular Hours',
    'Total Raw Extra Hours',
    'Total Approved Extra Hours',
    'Total Payable Minutes',
    'Total Salary',
    'Total Advance Paid',
    'Weekly Pay Date',
    'Monthly Pay Date',
  ];

  const rows = Array.from(byStaff.values())
    .sort((a, b) => a.staffId.localeCompare(b.staffId))
    .map((s) => [
      s.staffId,
      s.staffName,
      s.joiningDate,
      s.monthlySalary.toFixed(2),
      s.totalSessions,
      s.completedSessions,
      s.lateCount,
      s.autoClosedCount,
      s.needsReviewCount,
      (s.regularMinutes / 60).toFixed(2),
      s.rawExtraHours.toFixed(2),
      s.approvedExtraHours.toFixed(2),
      Math.max(0, Math.floor(s.payableMinutes)),
      s.totalSalary.toFixed(2),
      s.totalAdvancePaid.toFixed(2),
      s.weeklyPayDate,
      s.monthlyPayDate,
    ]);

  return toCsv(headers, rows);
}

module.exports = {
  escapeCsvCell,
  toCsv,
  buildDetailedAttendanceCsv,
  buildSummaryAttendanceCsv,
};
