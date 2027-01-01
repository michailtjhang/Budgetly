"use client";

import { useEffect, useState } from "react";
import {
    X,
    MessageCircle,
    Check,
    Send,
    Trash2,
    AlertCircle,
} from "lucide-react";

interface WhatsAppSettingsModalProps {
    open: boolean;
    onClose: () => void;
}

interface WhatsappSettingData {
    id: number;
    phoneNumber: string;
    active: boolean;
    notifyOnMatured: boolean;
    notifyBeforeMatured: boolean;
    notifyAutoTransfer: boolean;
}

export default function WhatsAppSettingsModal({
    open,
    onClose,
}: WhatsAppSettingsModalProps) {
    const [phoneNumber, setPhoneNumber] = useState("");
    const [active, setActive] = useState(true);
    const [notifyOnMatured, setNotifyOnMatured] = useState(true);
    const [notifyBeforeMatured, setNotifyBeforeMatured] = useState(true);
    const [notifyAutoTransfer, setNotifyAutoTransfer] = useState(true);
    const [hasExisting, setHasExisting] = useState(false);
    const [fonnteConfigured, setFonnteConfigured] = useState(true);
    const [hasEnvFallback, setHasEnvFallback] = useState(false);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setFeedback(null);

        fetch("/api/whatsapp-settings")
            .then((res) => res.json())
            .then((data: {
                setting?: WhatsappSettingData | null;
                fonnteConfigured?: boolean;
                hasEnvFallback?: boolean;
            }) => {
                if (cancelled) return;
                setFonnteConfigured(Boolean(data.fonnteConfigured));
                setHasEnvFallback(Boolean(data.hasEnvFallback));
                if (data.setting) {
                    setHasExisting(true);
                    setPhoneNumber(data.setting.phoneNumber);
                    setActive(data.setting.active);
                    setNotifyOnMatured(data.setting.notifyOnMatured);
                    setNotifyBeforeMatured(data.setting.notifyBeforeMatured);
                    setNotifyAutoTransfer(data.setting.notifyAutoTransfer ?? true);
                } else {
                    setHasExisting(false);
                    setPhoneNumber("");
                    setActive(true);
                    setNotifyOnMatured(true);
                    setNotifyBeforeMatured(true);
                    setNotifyAutoTransfer(true);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setFeedback({ type: "err", text: "Gagal memuat pengaturan WhatsApp." });
                }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [open]);

    if (!open) return null;

    const handleSave = async () => {
        if (!phoneNumber.trim()) {
            setFeedback({ type: "err", text: "Masukkan nomor WhatsApp terlebih dahulu." });
            return;
        }
        setSaving(true);
        setFeedback(null);
        try {
            const res = await fetch("/api/whatsapp-settings", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    phoneNumber: phoneNumber.trim(),
                    active,
                    notifyOnMatured,
                    notifyBeforeMatured,
                    notifyAutoTransfer,
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                setFeedback({ type: "err", text: data.error || "Gagal menyimpan pengaturan." });
                return;
            }
            setHasExisting(true);
            if (data.setting?.phoneNumber) {
                setPhoneNumber(data.setting.phoneNumber);
            }
            setFonnteConfigured(Boolean(data.fonnteConfigured));
            setFeedback({ type: "ok", text: "Pengaturan notifikasi WhatsApp tersimpan!" });
        } catch {
            setFeedback({ type: "err", text: "Terjadi kesalahan jaringan saat menyimpan." });
        } finally {
            setSaving(false);
        }
    };

    const handleTest = async () => {
        setTesting(true);
        setFeedback(null);
        try {
            const res = await fetch("/api/whatsapp-settings/test", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ phoneNumber: phoneNumber.trim() || undefined }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                setFeedback({ type: "err", text: data.error || "Gagal mengirim pesan tes." });
                return;
            }
            setFeedback({ type: "ok", text: data.message || "Pesan tes terkirim ke WhatsApp!" });
        } catch {
            setFeedback({ type: "err", text: "Terjadi kesalahan jaringan saat tes kirim." });
        } finally {
            setTesting(false);
        }
    };

    const handleDelete = async () => {
        setDeleting(true);
        setFeedback(null);
        try {
            const res = await fetch("/api/whatsapp-settings", { method: "DELETE" });
            if (!res.ok) {
                setFeedback({ type: "err", text: "Gagal menghapus pengaturan WhatsApp." });
                return;
            }
            setHasExisting(false);
            setPhoneNumber("");
            setActive(true);
            setNotifyOnMatured(true);
            setNotifyBeforeMatured(true);
            setNotifyAutoTransfer(true);
            setFeedback({ type: "ok", text: "Nomor WhatsApp berhasil dihapus." });
        } catch {
            setFeedback({ type: "err", text: "Terjadi kesalahan jaringan saat menghapus." });
        } finally {
            setDeleting(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 animate-in fade-in">
            <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-6 border border-gray-100 relative max-h-[90vh] overflow-y-auto">
                <div className="flex items-center justify-between pb-4 border-b border-gray-100">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-2xl bg-emerald-100 flex items-center justify-center text-emerald-600 shadow-inner">
                            <MessageCircle className="w-5 h-5" />
                        </div>
                        <div>
                            <h3 className="text-lg font-bold text-gray-900">Notifikasi WhatsApp</h3>
                            <p className="text-xs text-gray-500">Notif deposito & auto transfer via Fonnte</p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-xl text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="mt-5 space-y-4">
                    {!loading && !fonnteConfigured && (
                        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <div className="space-y-1">
                                <p className="font-semibold">Token Fonnte belum diatur di server</p>
                                <p className="text-amber-800 leading-relaxed">
                                    Tambahkan <code className="bg-amber-100 px-1.5 py-0.5 rounded font-mono">FONNTE_TOKEN</code> di file{" "}
                                    <code className="bg-amber-100 px-1.5 py-0.5 rounded font-mono">.env</code> atau Environment Variables Vercel
                                    (ambil token dari dashboard <span className="font-semibold">md.fonnte.com</span>).
                                </p>
                            </div>
                        </div>
                    )}

                    {loading ? (
                        <div className="py-8 text-center text-sm text-gray-400">Memuat pengaturan...</div>
                    ) : (
                        <>
                            <div>
                                <label className="text-[11px] font-bold uppercase tracking-wider text-gray-400 block mb-1.5">
                                    Nomor WhatsApp Tujuan
                                </label>
                                <input
                                    type="tel"
                                    value={phoneNumber}
                                    onChange={(e) => setPhoneNumber(e.target.value)}
                                    placeholder="cth: 081234567890 atau 6281234567890"
                                    className="w-full px-3.5 py-2.5 rounded-2xl border border-gray-200 bg-gray-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 outline-none text-sm text-gray-900 transition-all"
                                />
                                {hasEnvFallback && !hasExisting && (
                                    <p className="text-[11px] text-emerald-600 mt-1">
                                        Default server (FONNTE_DEFAULT_TARGET) terdeteksi.
                                    </p>
                                )}
                            </div>

                            <div className="bg-gray-50 rounded-2xl p-3.5 border border-gray-100 space-y-3">
                                <button
                                    type="button"
                                    onClick={() => setActive((v) => !v)}
                                    className="w-full flex items-center justify-between text-left"
                                >
                                    <div>
                                        <p className="text-sm font-semibold text-gray-900">Aktifkan Notifikasi WA</p>
                                        <p className="text-xs text-gray-500">Kirim pesan otomatis ke nomor di atas</p>
                                    </div>
                                    <span
                                        className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                                            active ? "bg-emerald-600" : "bg-gray-300"
                                        }`}
                                    >
                                        <span
                                            className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                                                active ? "translate-x-5" : ""
                                            }`}
                                        />
                                    </span>
                                </button>

                                <div className="border-t border-gray-200/70 pt-3 space-y-2.5">
                                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={notifyOnMatured}
                                            onChange={(e) => setNotifyOnMatured(e.target.checked)}
                                            className="mt-0.5 w-4 h-4 rounded accent-emerald-600"
                                        />
                                        <span className="text-xs text-gray-700 leading-snug">
                                            <span className="font-semibold text-gray-900 block">Hari-H (Pencairan Deposito)</span>
                                            Notif saat deposito otomatis cair & saldo bertambah.
                                        </span>
                                    </label>

                                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={notifyBeforeMatured}
                                            onChange={(e) => setNotifyBeforeMatured(e.target.checked)}
                                            className="mt-0.5 w-4 h-4 rounded accent-emerald-600"
                                        />
                                        <span className="text-xs text-gray-700 leading-snug">
                                            <span className="font-semibold text-gray-900 block">H-3 &amp; H-1 (Pengingat Jatuh Tempo)</span>
                                            Ingatkan sebelum deposito cair (cek ARO / pencairan manual).
                                        </span>
                                    </label>

                                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={notifyAutoTransfer}
                                            onChange={(e) => setNotifyAutoTransfer(e.target.checked)}
                                            className="mt-0.5 w-4 h-4 rounded accent-emerald-600"
                                        />
                                        <span className="text-xs text-gray-700 leading-snug">
                                            <span className="font-semibold text-gray-900 block">Auto Transfer Rutin (H-1 &amp; Hari-H)</span>
                                            Pengingat besok &amp; notif saat transfer otomatis tercatat.
                                        </span>
                                    </label>
                                </div>
                            </div>

                            {feedback && (
                                <div
                                    className={`text-xs rounded-2xl px-3.5 py-2.5 flex items-start gap-2 border ${
                                        feedback.type === "ok"
                                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                                            : "bg-rose-50 border-rose-200 text-rose-800"
                                    }`}
                                >
                                    {feedback.type === "ok" ? (
                                        <Check className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                                    ) : (
                                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                                    )}
                                    <span>{feedback.text}</span>
                                </div>
                            )}

                            <div className="flex flex-col sm:flex-row gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={handleSave}
                                    disabled={saving}
                                    className="flex-1 py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold transition-all shadow-sm flex items-center justify-center gap-1.5"
                                >
                                    <Check className="w-4 h-4" />
                                    {saving ? "Menyimpan..." : "Simpan"}
                                </button>
                                <button
                                    type="button"
                                    onClick={handleTest}
                                    disabled={testing || !fonnteConfigured}
                                    className="py-2.5 px-4 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-700 border border-emerald-200 rounded-xl text-sm font-semibold transition-all flex items-center justify-center gap-1.5"
                                >
                                    <Send className="w-4 h-4" />
                                    {testing ? "Mengirim..." : "Kirim Tes"}
                                </button>
                            </div>

                            {hasExisting && (
                                <button
                                    type="button"
                                    onClick={handleDelete}
                                    disabled={deleting}
                                    className="w-full py-2 px-3 text-xs font-semibold text-rose-600 hover:bg-rose-50 rounded-xl transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    {deleting ? "Menghapus..." : "Hapus Nomor WhatsApp"}
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
