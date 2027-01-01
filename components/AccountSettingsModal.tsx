"use client";

import { useEffect, useState } from "react";
import { X, Settings2, Check, Trash2, Sparkles, Percent, Banknote } from "lucide-react";
import { ACCOUNT_PRESETS, type AccountKind } from "@/lib/account-presets";

export interface AccountSettingItem {
    id: number;
    accountName: string;
    kind: AccountKind;
    interestRate: number;
    taxRate: number;
    adminFee: number;
    billingDay: number;
    interestFrequency?: "daily" | "monthly";
    lastInterestDate?: string | null;
    active: boolean;
    lastRunPeriod: string | null;
    note: string | null;
}

interface AccountSettingsModalProps {
    open: boolean;
    onClose: () => void;
    accounts: string[];
    accountBalances: Record<string, number>;
    settings: AccountSettingItem[];
    onSettingsChange: (settings: AccountSettingItem[]) => void;
    onTransactionsUpdated: () => Promise<void>;
}

const formatRupiah = (n: number) => new Intl.NumberFormat("id-ID").format(Math.round(n));

export default function AccountSettingsModal({
    open,
    onClose,
    accounts,
    accountBalances,
    settings,
    onSettingsChange,
    onTransactionsUpdated,
}: AccountSettingsModalProps) {
    const [accountName, setAccountName] = useState("BRI");
    const [kind, setKind] = useState<AccountKind>("bank");
    const [interestRate, setInterestRate] = useState("0");
    const [taxRate, setTaxRate] = useState("20");
    const [adminFee, setAdminFee] = useState("11500");
    const [billingDay, setBillingDay] = useState(16);
    const [interestFrequency, setInterestFrequency] = useState<"daily" | "monthly">("monthly");
    const [active, setActive] = useState(true);
    const [note, setNote] = useState("");
    const [applyThisMonth, setApplyThisMonth] = useState(false);
    const [saving, setSaving] = useState(false);
    const [feedback, setFeedback] = useState<string | null>(null);

    const todayWibDay = new Date(Date.now() + 7 * 3600_000).getUTCDate();
    const isDueThisMonth = todayWibDay >= billingDay;

    const loadAccountValues = (name: string, list: AccountSettingItem[]) => {
        setAccountName(name);
        setFeedback(null);
        setApplyThisMonth(false);
        const existing = list.find((s) => s.accountName === name);
        if (existing) {
            setKind(existing.kind === "digital" ? "digital" : "bank");
            setInterestRate(String(existing.interestRate ?? 0));
            setTaxRate(String(existing.taxRate ?? 20));
            setAdminFee(String(existing.adminFee ?? 0));
            setBillingDay(existing.billingDay || 1);
            setInterestFrequency(existing.interestFrequency === "daily" ? "daily" : "monthly");
            setActive(existing.active);
            setNote(existing.note || "");
            return;
        }
        const preset = ACCOUNT_PRESETS.find((p) => p.accountName.toLowerCase() === name.toLowerCase());
        if (preset) {
            setKind(preset.kind);
            setInterestRate(String(preset.interestRate));
            setTaxRate(String(preset.taxRate));
            setAdminFee(String(preset.adminFee));
            setBillingDay(preset.billingDay);
            setInterestFrequency(preset.interestFrequency === "daily" ? "daily" : "monthly");
            setActive(true);
            setNote(preset.note);
        } else {
            setKind("bank");
            setInterestRate("0");
            setTaxRate("20");
            setAdminFee("0");
            setBillingDay(28);
            setInterestFrequency("monthly");
            setActive(true);
            setNote("");
        }
    };

    useEffect(() => {
        if (open) {
            loadAccountValues(accountName, settings);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    if (!open) return null;

    const allOptions = Array.from(
        new Set([...ACCOUNT_PRESETS.map((p) => p.accountName), ...accounts])
    );

    const handleSave = async () => {
        if (!accountName.trim()) return;
        setSaving(true);
        setFeedback(null);
        try {
            const isDailyMode = kind === "digital" && interestFrequency === "daily";
            const payload = {
                accountName: accountName.trim(),
                kind,
                interestRate: kind === "digital" ? Math.max(0, Number(interestRate.replace(",", ".")) || 0) : 0,
                taxRate: kind === "digital" ? Math.max(0, Math.min(100, Number(taxRate) || 0)) : 0,
                adminFee: Math.max(0, Number(adminFee) || 0),
                interestFrequency: isDailyMode ? "daily" : "monthly",
                billingDay: Math.max(1, Math.min(31, Number(billingDay) || 1)),
                active,
                note: note.trim() || null,
                applyThisMonth: isDailyMode ? applyThisMonth : isDueThisMonth ? applyThisMonth : false,
            };
            const res = await fetch("/api/account-settings", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) {
                setFeedback("Gagal menyimpan pengaturan.");
                return;
            }
            const saved: AccountSettingItem = data.setting;
            const exists = settings.some((s) => s.id === saved.id);
            const nextList = exists
                ? settings.map((s) => (s.id === saved.id ? saved : s))
                : [...settings, saved];
            nextList.sort((a, b) => a.kind.localeCompare(b.kind) || a.accountName.localeCompare(b.accountName));
            onSettingsChange(nextList);

            if (Array.isArray(data.appliedThisMonth) && data.appliedThisMonth.length > 0) {
                await onTransactionsUpdated();
                const r = data.appliedThisMonth[0];
                const info: string[] = [];
                if (r.interestAdded > 0) info.push(`bunga +Rp ${formatRupiah(r.interestAdded)}`);
                if (r.adminDeducted > 0) info.push(`admin -Rp ${formatRupiah(r.adminDeducted)}`);
                setFeedback(`Tersimpan & langsung dijalankan (${info.join(", ")})!`);
            } else {
                setFeedback(
                    active
                        ? isDailyMode
                            ? `Tersimpan! Bunga harian (${payload.interestRate}% p.a. ÷ 365) akan masuk otomatis setiap hari mulai besok.`
                            : isDueThisMonth
                                ? `Tersimpan! Berlaku otomatis mulai bulan depan (tgl ${payload.billingDay}).`
                                : `Tersimpan! Akan berjalan otomatis tgl ${payload.billingDay} bulan ini.`
                        : "Tersimpan (nonaktif)."
                );
            }
        } catch {
            setFeedback("Terjadi kesalahan jaringan.");
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (item: AccountSettingItem) => {
        if (!confirm(`Hapus aturan otomatis untuk akun ${item.accountName}?`)) return;
        const res = await fetch(`/api/account-settings/${item.id}`, { method: "DELETE" });
        if (res.ok) {
            onSettingsChange(settings.filter((s) => s.id !== item.id));
            setFeedback(`Aturan ${item.accountName} dihapus.`);
        }
    };

    const selectedBalance = accountBalances[accountName] || 0;
    const parsedRate = Number(interestRate.replace(",", ".")) || 0;
    const parsedTax = Number(taxRate) || 0;
    const estDailyInterest =
        kind === "digital" && selectedBalance > 0 && parsedRate > 0
            ? (() => {
                const gross = Math.round(selectedBalance * (parsedRate / 100) * (1 / 365));
                const tax = Math.round(gross * (Math.max(0, Math.min(100, parsedTax)) / 100));
                return Math.max(0, gross - tax);
            })()
            : 0;
    const estMonthlyInterest =
        kind === "digital" && selectedBalance > 0 && parsedRate > 0
            ? Math.round(
                selectedBalance *
                (parsedRate / 100) *
                (30 / 365) *
                (1 - Math.max(0, Math.min(100, parsedTax)) / 100)
            )
            : 0;

    return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150">
            <div className="bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]">
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 shrink-0">
                    <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-indigo-100 flex items-center justify-center text-indigo-600">
                            <Settings2 className="w-5 h-5" />
                        </div>
                        <div>
                            <h3 className="font-bold text-gray-900 text-sm sm:text-base">Bunga & Admin Akun</h3>
                            <p className="text-[11px] text-gray-500">Aturan otomatis bunga harian/bulanan &amp; admin rekening (bukan deposito)</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                        aria-label="Tutup"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Content */}
                <div className="p-5 overflow-y-auto space-y-5">
                    {/* Pilih Akun + Preset */}
                    <div className="space-y-3 bg-gray-50 rounded-2xl p-4 border border-gray-100">
                        <div>
                            <label className="block text-xs font-semibold text-gray-700 mb-1">Pilih Akun Bank</label>
                            <select
                                value={accountName}
                                onChange={(e) => loadAccountValues(e.target.value, settings)}
                                className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm font-medium"
                            >
                                {allOptions.map((acc) => {
                                    const hasRule = settings.some((s) => s.accountName === acc && s.active);
                                    return (
                                        <option key={acc} value={acc}>
                                            {acc}{hasRule ? " ✓" : ""} (Saldo: Rp {formatRupiah(accountBalances[acc] || 0)})
                                        </option>
                                    );
                                })}
                            </select>
                        </div>

                        {/* Quick Preset Buttons */}
                        <div>
                            <p className="text-[11px] text-gray-500 mb-1.5 flex items-center gap-1">
                                <Sparkles className="w-3 h-3 text-indigo-500" />
                                Preset cepat (nilai default pasaran 2025–2026):
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                                {["BRI", "BCA", "Mandiri", "BNI", "SeaBank", "Jago", "Krom Bank", "Superbank", "Bank Saqu", "blu by BCA"].map((pName) => (
                                    <button
                                        key={pName}
                                        type="button"
                                        onClick={() => loadAccountValues(pName, settings)}
                                        className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${accountName === pName
                                            ? "bg-indigo-600 text-white border-indigo-600"
                                            : "bg-white text-gray-600 border-gray-200 hover:bg-indigo-50"
                                            }`}
                                    >
                                        {pName}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Jenis Akun */}
                        <div className="grid grid-cols-2 gap-1.5 p-1 bg-white rounded-xl border border-gray-200">
                            <button
                                type="button"
                                onClick={() => setKind("digital")}
                                className={`py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${kind === "digital"
                                    ? "bg-emerald-600 text-white shadow-sm"
                                    : "text-gray-500 hover:text-gray-700"
                                    }`}
                            >
                                <Percent className="w-3.5 h-3.5" />
                                Bank Digital (Bunga)
                            </button>
                            <button
                                type="button"
                                onClick={() => setKind("bank")}
                                className={`py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${kind === "bank"
                                    ? "bg-rose-600 text-white shadow-sm"
                                    : "text-gray-500 hover:text-gray-700"
                                    }`}
                            >
                                <Banknote className="w-3.5 h-3.5" />
                                Bank Biasa (Admin)
                            </button>
                        </div>

                        {/* Fields */}
                        {kind === "digital" ? (
                            <div className="grid grid-cols-2 gap-2.5">
                                <div className="col-span-2">
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Frekuensi Cair Bunga</label>
                                    <div className="grid grid-cols-2 gap-1.5 p-1 bg-white rounded-xl border border-gray-200">
                                        <button
                                            type="button"
                                            onClick={() => { setInterestFrequency("daily"); setApplyThisMonth(false); }}
                                            className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all ${interestFrequency === "daily"
                                                ? "bg-emerald-600 text-white shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Tiap Hari (Harian)
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { setInterestFrequency("monthly"); setApplyThisMonth(false); }}
                                            className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all ${interestFrequency === "monthly"
                                                ? "bg-indigo-600 text-white shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Tiap Bulan (Bulanan)
                                        </button>
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Bunga (% p.a.)</label>
                                    <input
                                        type="number"
                                        step="0.05"
                                        min="0"
                                        max="100"
                                        value={interestRate}
                                        onChange={(e) => setInterestRate(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Pajak Bunga (%)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        value={taxRate}
                                        onChange={(e) => setTaxRate(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                    />
                                </div>
                                <div className={interestFrequency === "daily" && !(Number(adminFee) > 0) ? "col-span-2" : ""}>
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Admin Bulanan (Rp)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={adminFee}
                                        onChange={(e) => setAdminFee(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                    />
                                </div>
                                {(interestFrequency === "monthly" || Number(adminFee) > 0) && (
                                    <div>
                                        <label className="block text-[11px] font-medium text-gray-600 mb-1">
                                            {interestFrequency === "daily" ? "Tanggal Potong Admin" : "Tanggal Proses"}
                                        </label>
                                        <input
                                            type="number"
                                            min="1"
                                            max="31"
                                            value={billingDay}
                                            onChange={(e) => setBillingDay(Number(e.target.value))}
                                            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                        />
                                    </div>
                                )}
                                {interestFrequency === "daily" ? (
                                    <p className="col-span-2 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-3 py-2 leading-relaxed">
                                        {selectedBalance > 0 && parsedRate > 0 ? (
                                            <>
                                                Est. bunga bersih harian (<b>{interestRate}% p.a. ÷ 365</b>):{" "}
                                                <b>+Rp {formatRupiah(estDailyInterest)}/hari</b>{" "}
                                                <span className="text-emerald-600">(≈ +Rp {formatRupiah(estDailyInterest * 30)}/30 hr)</span>
                                            </>
                                        ) : (
                                            <>
                                                Rumus harian: Saldo × (<b>{interestRate || 0}% ÷ 365</b>) − pajak <b>{taxRate || 0}%</b>, otomatis masuk setiap hari.
                                            </>
                                        )}
                                    </p>
                                ) : (
                                    estMonthlyInterest > 0 && (
                                        <p className="col-span-2 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-3 py-2">
                                            Estimasi bunga bersih bulan ini dari saldo <b>Rp {formatRupiah(selectedBalance)}</b>: <b>+Rp {formatRupiah(estMonthlyInterest)}</b>/bln
                                        </p>
                                    )
                                )}
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-2.5">
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Biaya Admin / Bulan (Rp)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={adminFee}
                                        onChange={(e) => setAdminFee(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Setiap Tanggal</label>
                                    <input
                                        type="number"
                                        min="1"
                                        max="31"
                                        value={billingDay}
                                        onChange={(e) => setBillingDay(Number(e.target.value))}
                                        className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                                    />
                                </div>
                            </div>
                        )}

                        {note && (
                            <p className="text-[11px] text-gray-500 italic">{note}</p>
                        )}

                        <div className="flex flex-col gap-2 pt-1">
                            <label className="flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={active}
                                    onChange={(e) => setActive(e.target.checked)}
                                    className="rounded border-gray-300 text-indigo-600"
                                />
                                Aktifkan aturan otomatis untuk <b>{accountName}</b>
                            </label>
                            {active && kind === "digital" && interestFrequency === "daily" ? (
                                <label className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={applyThisMonth}
                                        onChange={(e) => setApplyThisMonth(e.target.checked)}
                                        className="rounded border-emerald-300 text-emerald-600"
                                    />
                                    <span>Kreditkan bunga 1 hari sekarang? (kalau tidak, mulai otomatis besok)</span>
                                </label>
                            ) : (
                                active && isDueThisMonth && (
                                    <label className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={applyThisMonth}
                                            onChange={(e) => setApplyThisMonth(e.target.checked)}
                                            className="rounded border-amber-300 text-amber-600"
                                        />
                                        <span>Tanggal {billingDay} sudah lewat bulan ini. Jalankan juga untuk bulan ini sekarang?</span>
                                    </label>
                                )
                            )}
                        </div>

                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={saving}
                            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition-all disabled:opacity-70 flex items-center justify-center gap-2"
                        >
                            <Check className="w-4 h-4" />
                            {saving ? "Menyimpan..." : `Simpan Aturan ${accountName}`}
                        </button>

                        {feedback && (
                            <p className="text-xs font-medium text-center text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl py-2 px-3">
                                {feedback}
                            </p>
                        )}
                    </div>

                    {/* Daftar aturan tersimpan */}
                    <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-2.5">
                            Aturan Tersimpan ({settings.length})
                        </h4>
                        {settings.length === 0 ? (
                            <p className="text-xs text-gray-400 text-center py-4 bg-gray-50 rounded-2xl border border-dashed border-gray-200">
                                Belum ada aturan otomatis. Pilih akun atau klik preset di atas lalu simpan.
                            </p>
                        ) : (
                            <div className="space-y-2">
                                {settings.map((s) => (
                                    <div
                                        key={s.id}
                                        className={`flex items-center justify-between gap-2 p-3 rounded-xl border ${s.active ? "bg-white border-gray-200" : "bg-gray-50 border-gray-100 opacity-65"}`}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => loadAccountValues(s.accountName, settings)}
                                            className="min-w-0 flex-1 text-left"
                                        >
                                            <div className="flex items-center gap-1.5">
                                                <span className="font-semibold text-sm text-gray-900">{s.accountName}</span>
                                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${s.kind === "digital" ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}`}>
                                                    {s.kind === "digital" ? "Digital" : "Bank"}
                                                </span>
                                                {!s.active && (
                                                    <span className="px-2 py-0.5 rounded-full text-[10px] bg-gray-200 text-gray-600">Nonaktif</span>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-gray-500 mt-0.5">
                                                {s.kind === "digital" && s.interestRate > 0 ? `Bunga ${s.interestRate}% p.a. (pajak ${s.taxRate}%)` : ""}
                                                {s.kind === "digital" && s.interestRate > 0 && s.adminFee > 0 ? " • " : ""}
                                                {s.adminFee > 0 ? `Admin -Rp ${formatRupiah(s.adminFee)}` : ""}
                                                {s.interestRate === 0 && s.adminFee === 0 ? "Tidak ada bunga / admin" : ""}
                                                {s.kind === "digital" && s.interestRate > 0 && s.interestFrequency === "daily"
                                                    ? ` • Cair tiap hari${s.adminFee > 0 ? ` • Admin tgl ${s.billingDay}` : ""}`
                                                    : ` • Tiap tgl ${s.billingDay}`}
                                            </p>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleDelete(s)}
                                            className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg shrink-0"
                                            title="Hapus"
                                            aria-label={`Hapus aturan ${s.accountName}`}
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
