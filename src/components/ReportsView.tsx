import { useFeatures } from '../lib/featureContext.ts';
import { categories, groupLetters, toCSV } from '../lib/reportRows.ts';
import { officeYear } from '../lib/letterDates.ts';
import React, { useEffect, useState } from 'react';
import { reportSheet } from '../lib/excelReport.ts';
import {
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  CompanySettings,
  Department,
  LetterRecord,
  LetterType,
} from '../types.ts';

interface ReportsViewProps {
  dataRevision: number;
  departments: Department[];
  letterTypes: LetterType[];
  companySettings: CompanySettings | null;
  onSelectLetter: (letterId: number) => void;
}

type ReportTab =
  | 'BY_PERIOD'
  | 'BY_DEPARTMENT'
  | 'BY_TYPE'
  | 'BY_CATEGORY'
  | 'CANCELLED_ONLY'
  | 'MONTHLY_RECAP'
  | 'USER_ACTIVITY';

const tabs = [
  { id: 'BY_PERIOD', label: '1. Daftar per Periode' },
  { id: 'BY_DEPARTMENT', label: '2. Rekap per Departemen' },
  { id: 'BY_TYPE', label: '3. Rekap per Jenis Surat' },
  { id: 'BY_CATEGORY', label: '4. Masuk, Keluar & Internal' },
  { id: 'CANCELLED_ONLY', label: '5. Surat Dibatalkan' },
  { id: 'MONTHLY_RECAP', label: '6. Rekap Bulanan & Tahunan' },
  { id: 'USER_ACTIVITY', label: '7. Aktivitas Registrasi Pengguna' },
];

export function ReportsView({
  dataRevision,
  departments,
  letterTypes,
  companySettings,
  onSelectLetter,
}: ReportsViewProps) {
  async function authorizeOutput(kind: string, run: () => void | Promise<void>) {
    setOutputError('');
    try {
      await apiRequest('/api/output/' + kind + '?report=1');
      await run();
    } catch (error) {
      setOutputError(error instanceof Error ? error.message : 'Gagal memproses permintaan.');
    }
  }
  const enabled = useFeatures();
  const [reportTab, setReportTab] = useState<ReportTab>('BY_PERIOD');
  const [annual, setAnnual] = useState(false);
  const [category, setCategory] = useState('ALL');
  const [departmentId, setDepartmentId] = useState('');
  const [letterTypeId, setLetterTypeId] = useState('');
  const [year, setYear] = useState(String(officeYear()));
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [letters, setLetters] = useState<LetterRecord[]>([]);
  const [userActivity, setUserActivity] = useState<
    Array<{
      userUid: string;
      userName: string;
      total: number;
      registered: number;
      draft: number;
      cancelled: number;
    }>
  >([]);
  const [loading, setLoading] = useState(true);

  const [outputError, setOutputError] = useState('');
  const [error, setError] = useState('');
  const loadReports = async (signal: AbortSignal) => {
    if (dateFrom && dateTo && dateFrom > dateTo) {
      setLetters([]);
      setUserActivity([]);
      setLoading(false);
      setError('Tanggal awal harus sebelum atau sama dengan tanggal akhir.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (category !== 'ALL') params.set('category', category);
      if (departmentId) params.set('departmentId', departmentId);
      if (letterTypeId) params.set('letterTypeId', letterTypeId);
      if (year !== 'ALL') params.set('year', year);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      if (reportTab === 'CANCELLED_ONLY') {
        params.set('status', 'CANCELLED');
      }

      const res = await apiRequest<{
        letters: LetterRecord[];
        userActivity: typeof userActivity;
      }>(`/api/reports?${params.toString()}`, { signal });
      if (signal.aborted) return;

      setLetters(res.letters);
      setUserActivity(res.userActivity);
    } catch {
      if (!signal.aborted) {
        setLetters([]);
        setUserActivity([]);
        setError('Laporan gagal dimuat. Periksa akses dan coba lagi.');
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    loadReports(controller.signal);
    return () => controller.abort();
  }, [dataRevision, reportTab, category, departmentId, letterTypeId, year, dateFrom, dateTo]);

  const summary = React.useMemo(() => {
    if (reportTab === 'BY_PERIOD' || reportTab === 'CANCELLED_ONLY') return null;
    if (reportTab === 'USER_ACTIVITY') return userActivity.map(u => ({
      Pencatat: u.userName, Terdaftar: u.registered, Draft: u.draft, Dibatalkan: u.cancelled, Total: u.total,
    }));
    return groupLetters(reportTab, letters, annual);
  }, [letters, reportTab, userActivity, annual]);

  const buildExportRows = () => summary ??
    letters.map((l, idx) => ({
      No: idx + 1,
      'ID Registrasi': l.letterCode,
      'Nomor Surat Resmi': l.officialNumber || '[DRAFT]',
      'Nomor Asli Pengirim (Surat Masuk)': l.externalOriginalNumber || '-',
      Kategori:
        l.category === 'OUTGOING'
          ? 'Surat Keluar'
          : l.category === 'INCOMING'
          ? 'Surat Masuk'
          : 'Surat Internal',
      'Status Administratif':
        l.status === 'REGISTERED'
          ? 'Terdaftar'
          : l.status === 'DRAFT'
          ? 'Draft'
          : 'Dibatalkan',
      Departemen: l.department ? `${l.department.code} - ${l.department.name}` : '-',
      'Jenis Surat': l.letterType ? `${l.letterType.code} - ${l.letterType.name}` : '-',
      Klasifikasi: l.classification?.code || '-',
      'Tanggal Surat': l.letterDate,
      'Tanggal Registrasi': l.registrationDate,
      Perihal: l.subject,
      Pengirim: l.sender,
      Penerima: l.recipient,
      Tujuan: l.destination,
      'Pencatat': l.createdByName,
      'Alasan Pembatalan': l.cancellationReason || '-',
    }));

  const exportName = reportTab === 'MONTHLY_RECAP' && annual ? 'yearly_recap' : reportTab.toLowerCase();
  const handleExportCSV = () => {
    const rows = buildExportRows();
    if (rows.length === 0) return;
    const blob = new Blob([toCSV(rows)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laporan-surat-${exportName}-${year}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportXLSX = async () => {
    const sheet = reportSheet(buildExportRows());
    if (!sheet.length) return;
    const { default: writeExcelFile } = await import('write-excel-file/browser');
    await writeExcelFile(sheet, { sheet: 'Laporan Surat' })
      .toFile(`laporan-surat-${exportName}-${year}.xlsx`);
  };

  return (
    <div className="space-y-6">
      {(error || outputError) && <p role="alert" className="text-red-700">{error || outputError}</p>}
      {/* Header & Export Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 no-print">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Laporan & Rekapitulasi Administrasi Surat
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Laporan mengikuti filter aktif dan hak akses perusahaan.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {enabled.csv && <button
            type="button"
            disabled={loading || !!error || !letters.length}
            onClick={() => authorizeOutput('csv', handleExportCSV)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-blue-700" />
            <span>Export CSV</span>
          </button>}

          {enabled.excel && <button
            type="button"
            disabled={loading || !!error || !letters.length}
            onClick={() => authorizeOutput('excel', handleExportXLSX)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Export Excel (.XLSX)</span>
          </button>}

          {enabled.print && <button
            type="button"
            disabled={loading || !!error || !letters.length}
            onClick={() => authorizeOutput('print', () => window.print())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Cetak / Export PDF</span>
          </button>}
        </div>
      </div>

      {/* 7 Report Type Selector & Filter Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 no-print">
        <div className="flex flex-wrap gap-1.5 p-1 bg-slate-100 rounded-lg">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setReportTab(t.id as ReportTab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                reportTab === t.id
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
          {reportTab === 'MONTHLY_RECAP' && (
            <label className="text-[11px] font-medium text-slate-500">Kelompokkan berdasarkan
              <select className="block w-full mt-1 p-2 text-xs bg-slate-50 border rounded-lg"
                value={annual ? 'year' : 'month'} onChange={e => setAnnual(e.target.value === 'year')}>
                <option value="month">Bulan</option>
                <option value="year">Tahun</option>
              </select>
            </label>
          )}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Kategori Surat
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
            >
              <option value="ALL">Semua Kategori</option>
              <option value="OUTGOING">Surat Keluar</option>
              <option value="INCOMING">Surat Masuk</option>
              <option value="INTERNAL">Surat Internal</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Departemen</label>
            <select
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
            >
              <option value="">Semua Departemen</option>
              {departments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>
          </div>

          <label className="block text-[11px] font-medium text-slate-500">Jenis Surat
            <select value={letterTypeId} onChange={e => setLetterTypeId(e.target.value)}
              className="block w-full mt-1 p-2 text-xs bg-slate-50 border rounded-lg">
              <option value="">Semua Jenis</option>
              {letterTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Tahun Surat</label>
            <select
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
            >
              {Array.from({ length: 5 }, (_, i) => officeYear() - 2 + i).map((y) => (
                <option key={y} value={String(y)}>{y}</option>
              ))}
              <option value="ALL">Semua Tahun</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Dari Tanggal
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Sampai Tanggal
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>
        </div>
      </div>

      {/* Printable Report Canvas */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        {/* Official Report Header */}
        <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              {companySettings?.companyName || 'PT Nusantara Teknologi Mandiri'}
            </h3>
            <p className="text-xs text-slate-500">{companySettings?.address}</p>
          </div>
          <div className="text-left sm:text-right">
            <div className="text-xs font-bold text-slate-900">
              LAPORAN RESMI ADMINISTRASI SURAT KANTOR
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              <strong>{tabs.find(t => t.id === reportTab)?.label}</strong><br />
              {[year === 'ALL' ? 'Semua Tahun' : year, dateFrom && 'Mulai ' + dateFrom, dateTo && 'Hingga ' + dateTo,
                categories[category as keyof typeof categories], departments.find(d => String(d.id) === departmentId)?.name,
                letterTypes.find(t => String(t.id) === letterTypeId)?.name].filter(Boolean).join(' · ')}
              {!loading && <> · {letters.length} surat</>}
            </div>
          </div>
        </div>

        {!loading && !error && !letters.length && <p>Tidak ada surat untuk filter ini.</p>}
        {!loading && !!summary?.length && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead><tr>{Object.keys(summary[0]).map(key => <th className="p-3 bg-slate-50" key={key}>{key}</th>)}</tr></thead>
              <tbody>{summary.map((row, index) => (
                <tr key={index} className="border-b border-slate-200">
                  {Object.entries(row).map(([key, value]) => <td className="p-3" key={key}>{value}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <div className={summary ? 'overflow-x-auto no-print' : 'overflow-x-auto'}>
          <h4 className="text-xs font-bold text-slate-900 mb-3">
            Daftar Buku Agenda Surat ({letters.length} Rekaman)
          </h4>
          <table className="w-full text-left border-collapse border border-slate-200 text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                <th className="py-2.5 px-3">No</th>
                <th className="py-2.5 px-3">Nomor Surat Resmi</th>
                <th className="py-2.5 px-3">Kategori · Dept · Jenis</th>
                <th className="py-2.5 px-3">Tgl Surat</th>
                <th className="py-2.5 px-3">Perihal</th>
                <th className="py-2.5 px-3">Pengirim → Penerima</th>
                <th className="py-2.5 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    Memuat data laporan...
                  </td>
                </tr>
              ) : (
                letters.map((l, index) => (
                  <tr
                    key={l.id}
                    onClick={() => onSelectLetter(l.id)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="py-2.5 px-3 font-mono text-slate-500">{index + 1}</td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                      {l.officialNumber || `[DRAFT: ${l.letterCode}]`}
                      {l.externalOriginalNumber && (
                        <div className="text-[10px] font-normal text-teal-700">
                          Asli: {l.externalOriginalNumber}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                      {l.category} · {l.department?.code} · {l.letterType?.code}
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">{l.letterDate}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-900">{l.subject}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {l.sender} → {l.recipient}
                    </td>
                    <td className="py-2.5 px-3 font-semibold whitespace-nowrap">
                      {l.status === 'REGISTERED'
                        ? 'Terdaftar'
                        : l.status === 'DRAFT'
                        ? 'Draft'
                        : `Dibatalkan (${l.cancellationReason || ''})`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
