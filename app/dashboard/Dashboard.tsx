"use client";

import { useEffect, useRef, useState } from "react";
import { UserButton, useUser } from "@clerk/nextjs";
import Image from "next/image";
import {
    ArrowUpCircle,
    ArrowDownCircle,
    Wallet,
    PlusCircle,
    History,
    TrendingUp,
    TrendingDown,
    Pencil,
    Trash2,
    Calendar,
    XCircle,
    Search,
    ChevronDown,
    Check,
    Plus,
    Tag,
    Coffee,
    Camera,
    ImageIcon,
    ScanLine,
    X,
    Sparkles,
    AlertCircle,
    Send,
    Copy,
    Home,
    User,
    Bell,
    Settings2,
    MessageCircle,
    Play,
    Pause,
    Repeat
} from "lucide-react";
import FinancialChart from "@/components/FinancialChart";
import AccountSettingsModal, { type AccountSettingItem } from "@/components/AccountSettingsModal";
import WhatsAppSettingsModal from "@/components/WhatsAppSettingsModal";
import {
    DEPOSIT_TENORS,
    DIGITAL_BANKS,
    INVESTMENT_PLATFORMS,
    INVESTMENT_TYPES,
    calculateDepositInterest,
    calculateMaturityDate,
    formatDateIndoShort,
    formatDateInput,
    getDaysUntilMaturity,
    getTenorLabel,
    isDepositPrincipalTransaction,
} from "@/lib/deposit";

interface Transaction {
    id: number;
    type: "income" | "expense";
    description: string;
    amount: number;
    date: string;
    account?: string;
    category?: string;
}

interface Investment {
    id: number;
    name: string;
    platform: string;
    type: string;
    amount: number;
    units?: number | null;
    note?: string | null;
    startDate?: string | null;
    tenor?: string | null;
    maturityDate?: string | null;
    interestRate?: number | null;
    taxRate?: number | null;
    fundingAccount?: string | null;
    transactionId?: number | null;
    maturedAt?: string | null;
    payoutTransactionId?: number | null;
    interestTransactionId?: number | null;
}

interface Schedule {
    id: number;
    name: string;
    fromAccount: string;
    toAccount: string;
    amount: number;
    dayOfMonth: number;
    category?: string;
    transferType?: string;
    active: boolean;
    lastRun?: string | null;
    lastRunPeriod?: string | null;
}



const ACCOUNT_OPTIONS = ["BCA", "blu by BCA", "BRI", "BNI", "Mandiri", "BJB", "Permata", "SeaBank", "Jago", "Flip", "GoPay", "ShopeePay", "OVO", "DANA", "Bibit", "Stockbit", "Ajaib", "Superbank", "Bank Saqu", "Krom Bank", "Dana Darurat", "Uang Tunai", "Lainnya"];

const CATEGORY_OPTIONS = [
    { name: "Makanan & Minuman", icon: "🍔" },
    { name: "Belanja & Pakaian", icon: "🛍️" },
    { name: "Kesehatan & Skincare", icon: "✨" },
    { name: "Investasi & Saham", icon: "📈" },
    { name: "Top Up & Tabungan", icon: "🏦" },
    { name: "Komunikasi & Internet", icon: "📱" },
    { name: "Ibadah & Sosial", icon: "🙏" },
    { name: "Tempat Tinggal", icon: "🏠" },
    { name: "Hobby & Gaming", icon: "🎮" },
    { name: "Elektronik", icon: "🎧" },
    { name: "Transportasi", icon: "🚗" },
    { name: "Biaya Admin & Pajak", icon: "💸" },
    { name: "Pendidikan", icon: "📚" },
    { name: "Tagihan", icon: "📝" },
    { name: "Penghasilan", icon: "💰" },
    { name: "Bunga", icon: "🌱" },
    { name: "Lainnya", icon: "🏷️" }
];

export default function Dashboard() {
    // PWA (standalone) terdeteksi -> pakai tampilan ala aplikasi mobile; browser biasa tetap tampilan lama
    const [isApp, setIsApp] = useState(false);
    useEffect(() => {
        const mq = window.matchMedia("(display-mode: standalone)");
        const check = () => {
            const app = mq.matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
            setIsApp(app);
            document.cookie = `budgetly_pwa=${app ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
        };
        check();
        mq.addEventListener("change", check);
        return () => mq.removeEventListener("change", check);
    }, []);
    const showTab = (t: string) => !isApp || tab === t;

    // 🔔 Push Notification
    const [notifState, setNotifState] = useState<"unsupported" | "off" | "on" | "denied">("off");
    const [notifBusy, setNotifBusy] = useState(false);
    useEffect(() => {
        if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setNotifState("unsupported"); return; }
        if (Notification.permission === "denied") { setNotifState("denied"); return; }
        navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => setNotifState(sub ? "on" : "off")).catch(() => {});
    }, []);
    const toggleNotifications = async () => {
        setNotifBusy(true);
        try {
            const reg = await navigator.serviceWorker.ready;
            const existing = await reg.pushManager.getSubscription();
            if (existing) {
                await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: existing.endpoint }) });
                await existing.unsubscribe();
                setNotifState("off");
            } else {
                const perm = await Notification.requestPermission();
                if (perm !== "granted") { setNotifState(perm === "denied" ? "denied" : "off"); return; }
                const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";
                const pad = "=".repeat((4 - (key.length % 4)) % 4);
                const raw = atob((key + pad).replace(/-/g, "+").replace(/_/g, "/"));
                const appKey = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
                const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
                const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
                if (!res.ok) throw new Error("subscribe failed");
                setNotifState("on");
            }
        } catch (e) {
            console.error(e);
            alert("Gagal mengatur notifikasi. Coba lagi.");
        } finally {
            setNotifBusy(false);
        }
    };

    type Tab = "home" | "history" | "add" | "invest" | "profile";
    const [tab, setTab] = useState<Tab>("home");
    const changeTab = (t: Tab) => { setTab(t); window.scrollTo({ top: 0 }); };
    const [transactions, setTransactions] = useState<Transaction[]>([]);
    const [description, setDescription] = useState("");
    const [amount, setAmount] = useState<number | "">("");
    const [type, setType] = useState<"income" | "expense">("income");
    const [date, setDate] = useState(new Date().toISOString().split("T")[0]); // Default today
    const [account, setAccount] = useState("BRI");
    const [customAccount, setCustomAccount] = useState("");
    const [category, setCategory] = useState("Lainnya");
    const [customCategory, setCustomCategory] = useState("");
    const [editingId, setEditingId] = useState<number | null>(null);
    const [accountSearch, setAccountSearch] = useState("");
    const [showAccountDropdown, setShowAccountDropdown] = useState(false);
    const [categorySearch, setCategorySearch] = useState("");
    const [showCategoryDropdown, setShowCategoryDropdown] = useState(false);

    // Telegram Bot Linking State
    const { user } = useUser();
    const [showTelegramModal, setShowTelegramModal] = useState(false);
    const [showWhatsappModal, setShowWhatsappModal] = useState(false);
    const [copiedId, setCopiedId] = useState(false);

    // ⚙️ Pengaturan Bunga & Biaya Admin Akun
    const [accountSettings, setAccountSettings] = useState<AccountSettingItem[]>([]);
    const [showAccountSettingsModal, setShowAccountSettingsModal] = useState(false);

    // Filter State
    const [activeFilter, setActiveFilter] = useState<"all" | "income" | "expense">("all");
    const [activeAccountFilter, setActiveAccountFilter] = useState<string>("all");
    const [activeCategoryFilter, setActiveCategoryFilter] = useState<string>("all");
    const [historyAccountSearch, setHistoryAccountSearch] = useState("");
    const [showHistoryAccountDropdown, setShowHistoryAccountDropdown] = useState(false);
    const [historyCategorySearch, setHistoryCategorySearch] = useState("");
    const [showHistoryCategoryDropdown, setShowHistoryCategoryDropdown] = useState(false);
    const [selectedMonth, setSelectedMonth] = useState(new Date().toISOString().slice(0, 7)); // YYYY-MM
    const [loading, setLoading] = useState(false);

    // 📅 Custom Month Picker State
    const [showMonthPicker, setShowMonthPicker] = useState(false);
    const [pickerYear, setPickerYear] = useState(new Date().getFullYear());
    const [pickerPos, setPickerPos] = useState({ top: 0, right: 0 });

    const MONTHS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

    const monthPickerRef = useRef<HTMLDivElement>(null);
    const monthBtnRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (monthPickerRef.current && !monthPickerRef.current.contains(e.target as Node)
                && monthBtnRef.current && !monthBtnRef.current.contains(e.target as Node)) {
                setShowMonthPicker(false);
            }
        };
        if (showMonthPicker) {
            document.addEventListener("mousedown", handleClickOutside);
        }
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [showMonthPicker]);

    const openMonthPicker = () => {
        if (monthBtnRef.current) {
            const rect = monthBtnRef.current.getBoundingClientRect();
            setPickerPos({
                top: rect.bottom + 8,
                right: window.innerWidth - rect.right,
            });
        }
        setPickerYear(parseInt(selectedMonth.split("-")[0]));
        setShowMonthPicker(!showMonthPicker);
    };

    const selectMonth = (monthIndex: number) => {
        const mm = String(monthIndex + 1).padStart(2, "0");
        setSelectedMonth(`${pickerYear}-${mm}`);
        setShowMonthPicker(false);
    };

    const displayMonthLabel = () => {
        const [y, m] = selectedMonth.split("-");
        return `${MONTHS_ID[parseInt(m) - 1]} ${y}`;
    };

    // 📈 Investasi & Jadwal State
    const [investments, setInvestments] = useState<Investment[]>([]);
    const [invName, setInvName] = useState("");
    const [invPlatform, setInvPlatform] = useState("Jago");
    const [invType, setInvType] = useState("Deposito");
    const [invAmount, setInvAmount] = useState<number | "">("");
    const [invUnits, setInvUnits] = useState<number | "">("");
    const [invStartDate, setInvStartDate] = useState(new Date().toISOString().split("T")[0]);
    const [invTenor, setInvTenor] = useState("1m");
    const [invInterestRate, setInvInterestRate] = useState<string>("");
    const [invTaxEnabled, setInvTaxEnabled] = useState(true);
    const [invDeductAccount, setInvDeductAccount] = useState(true);
    const [invFundingAccount, setInvFundingAccount] = useState("Jago");
    const [editingInvId, setEditingInvId] = useState<number | null>(null);
    const [invFilterType, setInvFilterType] = useState("all");
    const [invFilterPlatform, setInvFilterPlatform] = useState("all");
    const [invFilterTenor, setInvFilterTenor] = useState("all");
    const [invFilterStatus, setInvFilterStatus] = useState("active");
    const invFormRef = useRef<HTMLDivElement>(null);
    const [schedules, setSchedules] = useState<Schedule[]>([]);
    const [editingSchId, setEditingSchId] = useState<number | null>(null);
    const [schName, setSchName] = useState("");
    const [schFrom, setSchFrom] = useState("Jago");
    const [schTo, setSchTo] = useState("Bibit");
    const [schAmount, setSchAmount] = useState<number | "">("");
    const [schDay, setSchDay] = useState(1);
    const [schType, setSchType] = useState<"internal" | "external">("internal");
    const [schCategory, setSchCategory] = useState("Tagihan");
    const [schRunThisMonth, setSchRunThisMonth] = useState(false);
    const [schFeedback, setSchFeedback] = useState<string | null>(null);
    const [runningSchId, setRunningSchId] = useState<number | null>(null);
    const [invLoading, setInvLoading] = useState(false);
    const [schLoading, setSchLoading] = useState(false);

    // 📷 Scan Invoice State
    const [showScanModal, setShowScanModal] = useState(false);
    const [scanLoading, setScanLoading] = useState(false);
    const [scanPreview, setScanPreview] = useState<string | null>(null);
    const [scanError, setScanError] = useState<string | null>(null);
    const [scanSuccess, setScanSuccess] = useState(false);
    const [scanConfidence, setScanConfidence] = useState<number>(0);

    // 🚀 Load data dari JSON via API
    useEffect(() => {
        fetch("/api/transactions")
            .then((res) => res.json())
            .then((data) => {
                if (Array.isArray(data)) {
                    setTransactions(data);
                } else {
                    console.error("Failed to fetch transactions:", data);
                    setTransactions([]);
                }
            })
            .catch(err => {
                console.error("Network error:", err);
                setTransactions([]);
            });
    }, []);

    useEffect(() => {
        // Ambil investments & account settings dulu agar pencairan deposito & bunga/admin bulanan otomatis sinkron
        Promise.all([
            fetch("/api/investments"),
            fetch("/api/schedules"),
            fetch("/api/account-settings"),
        ])
            .then(async ([investmentRes, scheduleRes, accSettingsRes]) => {
                const invData = await investmentRes.json();
                setInvestments(Array.isArray(invData) ? invData : []);
                const schData = await scheduleRes.json();
                setSchedules(Array.isArray(schData) ? schData : []);
                if (accSettingsRes.ok) {
                    const asData = await accSettingsRes.json();
                    setAccountSettings(Array.isArray(asData.settings) ? asData.settings : []);
                }
                await refreshTransactions();
            })
            .catch(() => {
                setInvestments([]);
                setSchedules([]);
            });
    }, []);

    const refreshTransactions = async () => {
        try {
            const res = await fetch("/api/transactions");
            const data = await res.json();
            if (Array.isArray(data)) setTransactions(data);
        } catch {
            // ignore
        }
    };

    const resetInvestmentForm = () => {
        setEditingInvId(null);
        setInvName("");
        setInvAmount("");
        setInvUnits("");
        setInvStartDate(new Date().toISOString().split("T")[0]);
        setInvTenor("1m");
        setInvInterestRate("");
        setInvTaxEnabled(true);
        setInvDeductAccount(true);
        setInvFundingAccount(invPlatform);
    };

    const handleEditInvestment = (inv: Investment) => {
        setEditingInvId(inv.id);
        setInvName(inv.name);
        setInvPlatform(inv.platform);
        setInvType(inv.type);
        setInvAmount(inv.amount);
        setInvUnits(inv.units ?? "");
        setInvStartDate(inv.startDate ? formatDateInput(inv.startDate) : new Date().toISOString().split("T")[0]);
        setInvTenor(inv.tenor || "1m");
        setInvInterestRate(inv.interestRate !== null && inv.interestRate !== undefined ? String(inv.interestRate) : "");
        setInvTaxEnabled((inv.taxRate ?? 20) > 0);
        setInvDeductAccount(Boolean(inv.transactionId));
        setInvFundingAccount(inv.fundingAccount || inv.platform);
        invFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    const saveInvestment = async () => {
        if (!invAmount || (invType !== "Deposito" && !invName.trim())) return;
        setInvLoading(true);
        const parsedRate = invInterestRate.trim() !== "" ? Number(invInterestRate.replace(",", ".")) : null;
        const payload = {
            name: invName.trim() || null,
            platform: invPlatform,
            type: invType,
            amount: Number(invAmount),
            units: invUnits ? Number(invUnits) : null,
            startDate: invType === "Deposito" ? invStartDate || null : null,
            tenor: invType === "Deposito" ? invTenor || null : null,
            interestRate: invType === "Deposito" && parsedRate !== null && !Number.isNaN(parsedRate) ? parsedRate : null,
            taxRate: invType === "Deposito" ? (invTaxEnabled ? 20 : 0) : null,
            deductFromAccount: invType === "Deposito" ? invDeductAccount : false,
            fundingAccount: invType === "Deposito" && invDeductAccount ? (invFundingAccount || invPlatform) : null,
        };
        try {
            const res = editingInvId
                ? await fetch(`/api/investments/${editingInvId}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                })
                : await fetch("/api/investments", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                });
            if (res.ok) {
                const saved: Investment = await res.json();
                if (editingInvId) {
                    setInvestments(investments.map((item) => (item.id === editingInvId ? saved : item)));
                } else {
                    setInvestments([saved, ...investments]);
                }
                resetInvestmentForm();
                // Sinkronkan saldo akun & riwayat transaksi setelah deposito memotong saldo
                await refreshTransactions();
            } else {
                const err = await res.json().catch(() => ({}));
                alert("Gagal menyimpan portofolio: " + (err.error || "Unknown error"));
            }
        } catch {
            alert("Terjadi kesalahan jaringan saat menyimpan portofolio.");
        }
        setInvLoading(false);
    };

    const previewMaturityDate = invType === "Deposito" && invStartDate && invTenor
        ? calculateMaturityDate(invStartDate, invTenor)
        : null;
    const previewDaysLeft = previewMaturityDate ? getDaysUntilMaturity(previewMaturityDate) : null;
    const previewRateNum = invInterestRate.trim() !== "" ? Number(invInterestRate.replace(",", ".")) : 0;
    const previewInterest = invType === "Deposito" && Number(invAmount) > 0 && previewRateNum > 0
        ? calculateDepositInterest({
            amount: Number(invAmount),
            interestRate: previewRateNum,
            startDate: invStartDate,
            maturityDate: previewMaturityDate,
            tenor: invTenor,
            taxRate: invTaxEnabled ? 20 : 0,
        })
        : null;

    const availableDepositPlatforms = Array.from(
        new Set([...DIGITAL_BANKS.slice(0, 8), ...investments.filter((i) => i.type === "Deposito").map((i) => i.platform)])
    );
    const availableInvPlatforms = Array.from(
        new Set([...INVESTMENT_PLATFORMS.filter((p) => p !== "Deposito"), ...investments.map((i) => i.platform)])
    );
    const filteredInvestments = investments.filter((inv) => {
        const matchType = invFilterType === "all" || inv.type === invFilterType;
        const matchPlatform = invFilterPlatform === "all" || inv.platform === invFilterPlatform;
        const matchTenor = invFilterTenor === "all" || inv.tenor === invFilterTenor;
        const matchStatus =
            invFilterStatus === "all"
            || (invFilterStatus === "active" && (inv.type !== "Deposito" || !inv.maturedAt))
            || (invFilterStatus === "settled" && inv.type === "Deposito" && Boolean(inv.maturedAt));
        return matchType && matchPlatform && matchTenor && matchStatus;
    });
    const allDeposits = investments.filter((inv) => inv.type === "Deposito");
    const totalDepositsAmount = allDeposits.reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
    const totalDepositsNetInterest = allDeposits.reduce((sum, d) => {
        const info = calculateDepositInterest({
            amount: d.amount,
            interestRate: d.interestRate,
            startDate: d.startDate,
            maturityDate: d.maturityDate,
            tenor: d.tenor,
            taxRate: d.taxRate,
        });
        return sum + (info ? info.netInterest : 0);
    }, 0);
    const upcomingDepositsCount = allDeposits.filter((d) => {
        const days = getDaysUntilMaturity(d.maturityDate);
        return days !== null && days >= 0 && days <= 7;
    }).length;
    const filteredTotalAmount = filteredInvestments.reduce((sum, inv) => sum + (Number(inv.amount) || 0), 0);

    const nowWibDate = new Date(Date.now() + 7 * 3600_000);
    const todayWibDay = nowWibDate.getUTCDate();
    const currentWibPeriodKey = `${nowWibDate.getUTCFullYear()}-${String(nowWibDate.getUTCMonth() + 1).padStart(2, "0")}`;

    const resetScheduleForm = () => {
        setEditingSchId(null);
        setSchName("");
        setSchFrom("Jago");
        setSchTo("Bibit");
        setSchAmount("");
        setSchDay(1);
        setSchType("internal");
        setSchCategory("Tagihan");
        setSchRunThisMonth(false);
    };

    const startEditSchedule = (s: Schedule) => {
        const isExternal = s.transferType === "external";
        setEditingSchId(s.id);
        setSchName(
            isExternal
                ? (s.name === `Transfer ke ${s.toAccount}` ? "" : s.name)
                : ""
        );
        setSchFrom(s.fromAccount);
        setSchTo(s.toAccount);
        setSchAmount(s.amount);
        setSchDay(s.dayOfMonth);
        setSchType(isExternal ? "external" : "internal");
        setSchCategory(s.category || (isExternal ? "Tagihan" : "Top Up & Tabungan"));
        setSchRunThisMonth(false);
        setSchFeedback(null);
    };

    const saveSchedule = async () => {
        if (!schAmount || Number(schAmount) <= 0 || !schTo.trim()) {
            setSchFeedback("Lengkapi akun/tujuan dan nominal transfer.");
            return;
        }
        if (schType === "external" && !schName.trim()) {
            setSchFeedback("Nama wajib diisi untuk Transfer Keluar.");
            return;
        }
        if (schType === "internal" && schFrom.trim() === schTo.trim()) {
            setSchFeedback("Akun asal dan akun tujuan tidak boleh sama.");
            return;
        }
        setSchLoading(true);
        setSchFeedback(null);
        try {
            const payload = {
                name: schType === "external" ? schName.trim() : "",
                fromAccount: schFrom.trim(),
                toAccount: schTo.trim(),
                amount: Number(schAmount),
                dayOfMonth: Number(schDay),
                transferType: schType,
                category: schType === "internal" ? "Top Up & Tabungan" : schCategory,
                ...(editingSchId ? { id: editingSchId } : { runThisMonth: schDay <= todayWibDay && schRunThisMonth }),
            };
            const res = await fetch("/api/schedules", {
                method: editingSchId ? "PATCH" : "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) {
                setSchFeedback(data?.error || "Gagal menyimpan jadwal auto transfer.");
                return;
            }
            if (editingSchId) {
                setSchedules((prev) => prev.map((s) => (s.id === editingSchId ? data : s)));
                setSchFeedback("Jadwal auto transfer diperbarui!");
            } else {
                setSchedules((prev) => [...prev, data].sort((a, b) => a.dayOfMonth - b.dayOfMonth));
                if (data.lastRunPeriod === currentWibPeriodKey && schDay <= todayWibDay && schRunThisMonth) {
                    await refreshTransactions();
                    setSchFeedback("Jadwal tersimpan & transfer bulan ini langsung dicatat!");
                } else {
                    setSchFeedback("Jadwal auto transfer berhasil ditambahkan!");
                }
            }
            resetScheduleForm();
        } catch {
            setSchFeedback("Terjadi kesalahan jaringan.");
        } finally {
            setSchLoading(false);
        }
    };

    const toggleScheduleActive = async (s: Schedule) => {
        setSchFeedback(null);
        const res = await fetch("/api/schedules", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: s.id, active: !s.active }),
        });
        if (res.ok) {
            const updated = await res.json();
            setSchedules((prev) => prev.map((item) => (item.id === s.id ? updated : item)));
        }
    };

    const runScheduleNow = async (s: Schedule) => {
        if (!confirm(`Jalankan auto transfer "${s.name}" (Rp ${formatRupiah(s.amount)}) sekarang untuk bulan ${currentWibPeriodKey}?`)) return;
        setRunningSchId(s.id);
        setSchFeedback(null);
        try {
            const res = await fetch("/api/schedules", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: s.id, runNow: true }),
            });
            const data = await res.json();
            if (res.ok && data.schedule) {
                setSchedules((prev) => prev.map((item) => (item.id === s.id ? data.schedule : item)));
                if (data.executed) {
                    await refreshTransactions();
                    setSchFeedback(`"${s.name}" berhasil dijalankan & saldo diperbarui!`);
                } else {
                    setSchFeedback(`"${s.name}" sudah pernah dijalankan bulan ini.`);
                }
            } else {
                setSchFeedback(data?.error || "Gagal menjalankan auto transfer.");
            }
        } catch {
            setSchFeedback("Terjadi kesalahan jaringan.");
        } finally {
            setRunningSchId(null);
        }
    };

    const deleteSchedule = async (id: number) => {
        if (!confirm("Hapus jadwal auto transfer ini?")) return;
        const res = await fetch(`/api/schedules?id=${id}`, { method: "DELETE" });
        if (res.ok) {
            setSchedules(schedules.filter((schedule) => schedule.id !== id));
            if (editingSchId === id) resetScheduleForm();
        }
    };

    // 💰 Tambah / Edit Transaksi
    const saveTransaction = async () => {
        if (!description || !amount || !date) return;
        setLoading(true);

        const transactionData = {
            type,
            description,
            amount: Number(amount),
            date: new Date(date).toISOString(),
            account: account === "Lainnya" ? customAccount : account,
            category: category === "Lainnya" ? customCategory : category,
        };

        try {
            let res;
            if (editingId) {
                // Edit Mode (PUT)
                res = await fetch("/api/transactions", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ id: editingId, ...transactionData }),
                });
            } else {
                // Add Mode (POST)
                res = await fetch("/api/transactions", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(transactionData),
                });
            }

            const saved = await res.json();

            if (res.ok) {
                if (editingId) {
                    setTransactions(transactions.map(t => t.id === editingId ? saved : t));
                    alert("Transaksi berhasil diupdate!");
                } else {
                    setTransactions([saved, ...transactions]);
                }
                resetForm();
                changeTab("history");
            } else {
                alert("Gagal menyimpan transaksi: " + (saved.error || "Unknown error"));
            }
        } catch (error) {
            console.error("Save error:", error);
            alert("Terjadi kesalahan jaringan");
        }
        setLoading(false);
    };

    const deleteTransaction = async (id: number) => {
        if (!confirm("Yakin mau hapus transaksi ini?")) return;

        try {
            const res = await fetch(`/api/transactions?id=${id}`, {
                method: "DELETE",
            });

            if (res.ok) {
                setTransactions(transactions.filter(t => t.id !== id));
            } else {
                alert("Gagal menghapus transaksi");
            }
        } catch (error) {
            console.error("Delete error:", error);
        }
    };

    const resetForm = () => {
        setDescription("");
        setAmount("");
        setType("income");
        setDate(new Date().toISOString().split("T")[0]);
        setAccount("BRI");
        setCustomAccount("");
        setCategory("Lainnya");
        setCustomCategory("");
        setEditingId(null);
    };

    // 📷 Scan Invoice Handler
    const handleScanImage = async (file: File) => {
        if (!file) return;

        // Show preview
        const reader = new FileReader();
        reader.onload = (e) => setScanPreview(e.target?.result as string);
        reader.readAsDataURL(file);

        setScanLoading(true);
        setScanError(null);
        setScanSuccess(false);

        try {
            const formData = new FormData();
            formData.append("image", file);

            const res = await fetch("/api/scan-invoice", {
                method: "POST",
                body: formData,
            });

            const data = await res.json();

            if (!res.ok || data.error) {
                setScanError(data.error || "Gagal membaca struk. Coba foto yang lebih jelas.");
                return;
            }

            // Auto-fill form
            setDescription(data.description || "");
            setAmount(data.amount || "");
            setDate(data.date || new Date().toISOString().split("T")[0]);
            setType(data.type || "expense");

            if (data.category && CATEGORY_OPTIONS.some(opt => opt.name === data.category)) {
                setCategory(data.category);
            } else {
                setCategory("Lainnya");
                setCustomCategory(data.category || "");
            }

            setScanConfidence(data.confidence || 0);
            setScanSuccess(true);

            // Close modal after short delay
            setTimeout(() => {
                setShowScanModal(false);
                setScanPreview(null);
                setScanSuccess(false);
                window.scrollTo({ top: 0, behavior: "smooth" });
            }, 1500);

        } catch (err) {
            console.error(err);
            setScanError("Terjadi kesalahan jaringan. Periksa koneksi internet.");
        } finally {
            setScanLoading(false);
        }
    };

    const closeScanModal = () => {
        setShowScanModal(false);
        setScanPreview(null);
        setScanError(null);
        setScanSuccess(false);
        setScanLoading(false);
    };

    const handleEdit = (t: Transaction) => {
        setDescription(t.description);
        setAmount(t.amount);
        setType(t.type);
        setDate(new Date(t.date).toISOString().split("T")[0]);

        if (t.account && !ACCOUNT_OPTIONS.includes(t.account)) {
            setAccount("Lainnya");
            setCustomAccount(t.account);
        } else {
            setAccount(t.account || "BRI");
            setCustomAccount("");
        }

        if (t.category && !CATEGORY_OPTIONS.some(opt => opt.name === t.category)) {
            setCategory("Lainnya");
            setCustomCategory(t.category);
        } else {
            setCategory(t.category || "Lainnya");
            setCustomCategory("");
        }

        setEditingId(t.id);
        setTab("add");

        // Scroll to top to see form
        window.scrollTo({ top: 0, behavior: "smooth" });
    };

    // ID transaksi internal pokok deposito (potong & cair) -> tetap memotong saldo akun,
    // tetapi disembunyikan dari Riwayat Transaksi & perhitungan bulanan.
    const hiddenDepositTxIds = new Set<number>();
    (investments || []).forEach((inv) => {
        if (inv.type === "Deposito") {
            if (inv.transactionId) hiddenDepositTxIds.add(inv.transactionId);
            if (inv.payoutTransactionId) hiddenDepositTxIds.add(inv.payoutTransactionId);
        }
    });

    // Filter Logic: Filter by Month (kecualikan transaksi internal pokok deposito)
    const filteredByMonth = (transactions || []).filter(t =>
        t &&
        t.date &&
        typeof t.date === "string" &&
        t.date.startsWith(selectedMonth) &&
        !isDepositPrincipalTransaction(t, hiddenDepositTxIds)
    );

    // Calculate Summary based on MONTHLY data
    // Categories that need "Net Outflow" logic: Top Up & Investasi
    const NET_ONLY_CATEGORIES = ["Top Up & Tabungan", "Investasi & Saham"];

    // 1. Calculate totals for normal categories
    const normalIncome = filteredByMonth
        .filter((t) => t.type === "income" && !NET_ONLY_CATEGORIES.includes(t.category || ""))
        .reduce((sum, t) => sum + (t.amount || 0), 0);

    const normalExpense = filteredByMonth
        .filter((t) => t.type === "expense" && !NET_ONLY_CATEGORIES.includes(t.category || ""))
        .reduce((sum, t) => sum + (t.amount || 0), 0);

    // 2. Calculate net for specialized categories
    let netSpecializedExpense = 0;
    let netSpecializedIncome = 0;

    NET_ONLY_CATEGORIES.forEach((catName) => {
        const catTransactions = filteredByMonth.filter(t => t.category === catName);
        const catIncome = catTransactions.filter(t => t.type === "income").reduce((s, t) => s + (Number(t.amount) || 0), 0);
        const catExpense = catTransactions.filter(t => t.type === "expense").reduce((s, t) => s + (Number(t.amount) || 0), 0);

        const netOutflow = catExpense - catIncome;
        if (netOutflow > 0) {
            netSpecializedExpense += netOutflow;
        } else if (netOutflow < 0) {
            netSpecializedIncome += Math.abs(netOutflow); // Surplus (untung) masuk Pemasukan
        }
    });

    // Final global totals for the dashboard boxes
    const income = normalIncome + netSpecializedIncome;
    const expense = normalExpense + netSpecializedExpense;

    const balance = income - expense;
    const remainingPercentage = income > 0 ? Math.round(((balance) / income) * 100) : 0;

    // Calculate Overall Summary (All Time)
    const totalIncomeAllTime = (transactions || [])
        .filter((t) => t && t.type === "income")
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

    const totalExpenseAllTime = (transactions || [])
        .filter((t) => t && t.type === "expense")
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

    const totalBalanceAllTime = totalIncomeAllTime - totalExpenseAllTime;

    // Calculate Balance by Account (All Time)
    const accountBalances = (transactions || []).reduce((acc, t) => {
        const accountName = t.account || "Lainnya";
        const amount = Number(t.amount) || 0;

        if (!acc[accountName]) {
            acc[accountName] = 0;
        }

        if (t.type === "income") {
            acc[accountName] += amount;
        } else {
            acc[accountName] -= amount;
        }

        return acc;
    }, {} as Record<string, number>);

    // Get unique accounts list including defaults
    const allAccounts = Array.from(new Set([...ACCOUNT_OPTIONS, ...Object.keys(accountBalances)]));

    // Final list filter for display
    const visibleTransactions = filteredByMonth.filter((t) => {
        const matchesType = activeFilter === "all" ? true : t.type === activeFilter;
        const matchesAccount = activeAccountFilter === "all" ? true : (t.account === activeAccountFilter || (activeAccountFilter === "Lainnya" && !ACCOUNT_OPTIONS.includes(t.account || "")));
        const matchesCategory = activeCategoryFilter === "all" ? true : (t.category === activeCategoryFilter || (activeCategoryFilter === "Lainnya" && !CATEGORY_OPTIONS.some(opt => opt.name === t.category)));
        return matchesType && matchesAccount && matchesCategory;
    });

    const formatRupiah = (amount: number) => {
        return new Intl.NumberFormat('id-ID').format(amount);
    };

    const getAccountColor = (acc: string) => {
        switch (acc) {
            case "BCA": return "bg-blue-100 text-blue-800";
            case "blu by BCA": return "bg-cyan-100 text-cyan-800";
            case "BRI": return "bg-blue-50 text-blue-600";
            case "BNI": return "bg-teal-50 text-teal-600";
            case "Mandiri": return "bg-yellow-100 text-yellow-700";
            case "BJB": return "bg-cyan-100 text-cyan-700";
            case "Permata": return "bg-lime-100 text-lime-700";
            case "SeaBank": return "bg-orange-100 text-orange-600";
            case "Jago": return "bg-fuchsia-100 text-fuchsia-600";
            case "Flip": return "bg-orange-500 text-white";
            case "GoPay": return "bg-green-100 text-green-600";
            case "ShopeePay": return "bg-orange-200 text-orange-800";
            case "OVO": return "bg-violet-100 text-violet-700";
            case "DANA": return "bg-sky-100 text-sky-600";
            case "Bibit": return "bg-emerald-100 text-emerald-600";
            case "Stockbit": return "bg-green-200 text-green-800";
            case "Ajaib": return "bg-purple-200 text-purple-800";
            case "Superbank": return "bg-yellow-400 text-yellow-950";
            case "Bank Saqu": return "bg-orange-200 text-orange-800";
            case "Krom Bank": return "bg-violet-200 text-violet-800";
            case "Neo Bank": return "bg-amber-100 text-amber-800";
            case "Allo Bank": return "bg-blue-100 text-blue-700";
            case "Dana Darurat": return "bg-red-100 text-red-600";
            case "Uang Tunai": return "bg-slate-200 text-slate-700";
            default: return "bg-gray-100 text-gray-600";
        }
    };

    return (
        <main className={`min-h-screen bg-gray-50 ${isApp ? "pb-28" : "pb-20"}`}>
            {!isApp && (
                <>
            {/* Navbar */}
            <nav className="w-full bg-white/80 backdrop-blur-md border-b border-gray-200 sticky top-0 z-10">
                <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
                    <div className="flex justify-between items-center h-16">
                        <div className="flex items-center gap-3">
                            <Image
                                src="/logo.png"
                                alt="Budgetly Logo"
                                width={40}
                                height={40}
                                className="object-contain rounded-xl"
                            />
                            <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-violet-600">
                                Budgetly
                            </h1>
                        </div>
                        <div className="flex items-center gap-3 sm:gap-4">
                            {/* Trakteer Button */}
                            <a
                                href="https://trakteer.id/michail.kx"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center justify-center p-2 sm:px-3 sm:py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-lg text-sm font-medium transition-colors border border-rose-100 shadow-sm"
                                title="Support on Trakteer"
                            >
                                <Coffee className="w-4 h-4 sm:mr-2" />
                                <span className="hidden sm:inline">Traktir Kopi</span>
                            </a>

                            {/* Month Picker Trigger Button */}
                            <button
                                ref={monthBtnRef}
                                onClick={openMonthPicker}
                                className="flex items-center gap-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 text-indigo-700 rounded-xl px-3 py-2 text-sm font-semibold transition-all shadow-sm"
                            >
                                <Calendar className="w-4 h-4" />
                                <span>{displayMonthLabel()}</span>
                                <ChevronDown className={`w-3.5 h-3.5 transition-transform text-indigo-400 ${showMonthPicker ? "rotate-180" : ""}`} />
                            </button>

                            {/* Connect Telegram Bot Button */}
                            <button
                                onClick={() => setShowTelegramModal(true)}
                                className="flex items-center gap-1.5 bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-700 rounded-xl px-2.5 py-2 text-xs sm:text-sm font-semibold transition-all shadow-sm"
                                title="Sambungkan Akun ke Bot Telegram"
                            >
                                <Send className="w-3.5 h-3.5 text-sky-500" />
                                <span className="hidden md:inline">Bot Telegram</span>
                            </button>

                            {/* WhatsApp Fonnte Notification Button */}
                            <button
                                onClick={() => setShowWhatsappModal(true)}
                                className="flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 rounded-xl px-2.5 py-2 text-xs sm:text-sm font-semibold transition-all shadow-sm"
                                title="Notifikasi Pencairan Deposito via WhatsApp (Fonnte)"
                            >
                                <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
                                <span className="hidden md:inline">Notif WA</span>
                            </button>

                            <UserButton afterSignOutUrl="/" />
                        </div>
                    </div>
                    {/* Mobile: extra space when no extra row needed */}
                    <div className="sm:hidden" />
                </div>
            </nav>

            {/* Running Text / Marquee Banner */}
            <div className="bg-rose-50 border-b border-rose-100 overflow-hidden py-2 relative flex items-center shadow-inner w-full">
                <div className="animate-marquee whitespace-nowrap flex items-center gap-6 text-sm font-medium text-rose-600 w-max shrink-0">
                    <span>☕ Suka dengan Budgetly? Dukung pengembangan aplikasi ini dengan traktir kopi kreatornya!</span>
                    <a href="https://trakteer.id/michail.kx" target="_blank" rel="noopener noreferrer" className="underline font-bold hover:text-rose-800 transition-colors">Traktir Sekarang &rarr;</a>
                    <span className="mx-8 opacity-50">&bull;</span>
                    <span>✨ Terima kasih sudah menggunakan Budgetly untuk mengatur keuanganmu! ✨</span>
                    <span className="mx-8 opacity-50">&bull;</span>
                    <span>🚀 Feedback kamu sangat berarti untuk versi Budgetly selanjutnya!</span>
                </div>
            </div>

                </>
            )}

            {/* Slim top bar: logo + month picker (hidden on form/invest/profile) */}
            {isApp && (tab === "home" || tab === "history") && (
                <header className="sticky top-0 z-20 bg-white/90 backdrop-blur-md border-b border-gray-200 pt-[env(safe-area-inset-top)]">
                    <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <Image src="/logo.png" alt="Budgetly Logo" width={32} height={32} className="object-contain rounded-lg" />
                            <h1 className="text-lg font-bold bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-violet-600">Budgetly</h1>
                        </div>
                        <button
                            ref={monthBtnRef}
                            onClick={openMonthPicker}
                            className="flex items-center gap-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 text-indigo-700 rounded-xl px-3 py-1.5 text-sm font-semibold"
                        >
                            <Calendar className="w-4 h-4" />
                            <span>{displayMonthLabel()}</span>
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform text-indigo-400 ${showMonthPicker ? "rotate-180" : ""}`} />
                        </button>
                    </div>
                </header>
            )}
            <div className={`max-w-5xl mx-auto ${isApp ? "px-3 py-4 space-y-5" : "px-4 sm:px-6 lg:px-8 py-8 space-y-8"}`}>

                <div className={showTab("home") ? (isApp ? "space-y-5" : "space-y-8") : "hidden"}>
                <div className={`relative overflow-hidden bg-gradient-to-br from-indigo-600 via-purple-600 to-violet-600 text-white shadow-xl shadow-indigo-200 ${isApp ? "rounded-2xl p-5" : "rounded-3xl p-8"}`}>
                    <div className={`relative z-10 flex flex-col md:flex-row justify-between items-start md:items-center ${isApp ? "gap-4" : "gap-6"}`}>
                        <div className={isApp ? "space-y-3 w-full" : "space-y-4"}>
                            <div>
                                <p className={`text-indigo-100 font-medium mb-1 ${isApp ? "text-sm" : ""}`}>
                                    Saldo Bulan {new Date(selectedMonth).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}
                                </p>
                                <h2 className={`font-bold tracking-tight break-words ${isApp ? "text-3xl" : "text-4xl md:text-5xl"}`}>
                                    Rp {formatRupiah(balance)}
                                </h2>
                            </div>

                            {/* Overall Balance Indicator */}
                            <div className={`flex flex-wrap ${isApp ? "gap-1.5" : "gap-2"}`}>
                                <div className="flex items-center gap-2 text-sm bg-white/10 w-fit px-3 py-1.5 rounded-full backdrop-blur-sm border border-white/20">
                                    <span className="text-indigo-100">Budget Bulan Ini:</span>
                                    <span className="font-bold">{remainingPercentage}%</span>
                                </div>
                                <div className={`flex items-center gap-2 text-sm bg-indigo-500/30 w-fit px-3 py-1.5 rounded-full backdrop-blur-sm border border-white/20 ${isApp ? "max-w-full" : ""}`}>
                                    <span className="text-indigo-100 italic">Total Saldo:</span>
                                    <span className="font-bold">Rp {formatRupiah(totalBalanceAllTime)}</span>
                                </div>
                            </div>
                        </div>

                        <div className={`grid grid-cols-2 w-full md:w-auto ${isApp ? "gap-2" : "gap-4"}`}>
                            <div className={`bg-white/10 backdrop-blur-md rounded-2xl border border-white/10 ${isApp ? "p-3 min-w-0" : "p-4 min-w-[140px]"}`}>
                                <div className="flex items-center gap-2 mb-2 text-indigo-100">
                                    <ArrowUpCircle className="w-4 h-4 text-emerald-300" />
                                    <span className="text-sm">Pemasukan</span>
                                </div>
                                <p className={`font-semibold break-words ${isApp ? "text-sm" : "text-xl"}`}>Rp {formatRupiah(income)}</p>
                            </div>
                            <div className={`bg-white/10 backdrop-blur-md rounded-2xl border border-white/10 ${isApp ? "p-3 min-w-0" : "p-4 min-w-[140px]"}`}>
                                <div className="flex items-center gap-2 mb-2 text-indigo-100">
                                    <ArrowDownCircle className="w-4 h-4 text-rose-300" />
                                    <span className="text-sm">Pengeluaran</span>
                                </div>
                                <p className={`font-semibold break-words ${isApp ? "text-sm" : "text-xl"}`}>Rp {formatRupiah(expense)}</p>
                            </div>
                        </div>
                    </div>

                    {/* Decorative circles */}
                    <div className="absolute top-0 right-0 -mr-20 -mt-20 w-64 h-64 rounded-full bg-white/10 blur-3xl"></div>
                    <div className="absolute bottom-0 left-0 -ml-20 -mb-20 w-64 h-64 rounded-full bg-indigo-500/30 blur-3xl"></div>
                </div>

                {/* Account Balances Scrollable Section */}
                {allAccounts.some(acc => (accountBalances[acc] || 0) !== 0) && (
                    <div>
                        <div className={`flex items-center justify-between px-1 ${isApp ? "mb-3" : "mb-4"}`}>
                            <h3 className={`font-semibold text-gray-800 ${isApp ? "text-base" : "text-lg"}`}>Saldo per Akun</h3>
                            <button
                                type="button"
                                onClick={() => setShowAccountSettingsModal(true)}
                                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-gray-200 hover:border-indigo-200 text-xs font-medium text-gray-600 hover:text-indigo-700 transition-colors shadow-sm"
                                title="Atur bunga bank digital & biaya admin bank bulanan"
                            >
                                <Settings2 className="w-3.5 h-3.5" />
                                <span>Bunga & Admin</span>
                            </button>
                        </div>
                        <div className={isApp ? "grid grid-cols-2 gap-2" : "flex gap-4 overflow-x-auto pb-4 snap-x"}>
                            {allAccounts
                                .filter(acc => (accountBalances[acc] || 0) !== 0)
                                .map((acc, idx) => {
                                    const balance = accountBalances[acc] || 0;
                                    const rule = accountSettings.find((s) => s.accountName === acc && s.active);
                                    return (
                                        <div key={idx} className={`bg-white rounded-2xl border border-gray-100 shadow-sm ${isApp ? "min-w-0 p-3" : "min-w-[160px] p-4 snap-start flex-shrink-0"}`}>
                                            <div className={`flex items-center ${isApp ? "gap-1.5 mb-1.5" : "gap-2 mb-2"}`}>
                                                <div className={`rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${isApp ? "w-7 h-7" : "w-8 h-8"} ${getAccountColor(acc)}`}>
                                                    {acc.substring(0, 1)}
                                                </div>
                                                <span className="text-sm font-medium text-gray-600 truncate">{acc}</span>
                                            </div>
                                            <p className={`font-bold break-words ${isApp ? "text-sm" : "text-lg"} ${balance >= 0 ? 'text-gray-900' : 'text-rose-600'}`}>
                                                Rp {formatRupiah(balance)}
                                            </p>
                                            {rule && (rule.interestRate > 0 || rule.adminFee > 0) && (
                                                <p className={`text-[10px] mt-1 font-medium truncate ${rule.kind === "digital" && rule.interestRate > 0 ? "text-emerald-600" : "text-rose-500"}`}>
                                                    {rule.kind === "digital" && rule.interestRate > 0
                                                        ? rule.interestFrequency === "daily"
                                                            ? `+${rule.interestRate}% p.a. • tiap hari`
                                                            : `+${rule.interestRate}% p.a. • tgl ${rule.billingDay}`
                                                        : `Admin -Rp ${formatRupiah(rule.adminFee)} • tgl ${rule.billingDay}`}
                                                </p>
                                            )}
                                        </div>
                                    );
                                })}
                        </div>
                    </div>
                )}

                {/* Charts Section */}
                <FinancialChart transactions={filteredByMonth} month={selectedMonth} compact={isApp} />
                </div>

                <div className={showTab("invest") ? "space-y-4 lg:space-y-6" : "hidden"}>
                {/* Ringkasan Portofolio & Auto Transfer */}
                {(() => {
                    const activeInvs = investments.filter((i) => !i.maturedAt);
                    const totalActive = activeInvs.reduce((s, i) => s + (Number(i.amount) || 0), 0);
                    const activeSchedules = schedules.filter((s) => s.active);
                    const monthlyAuto = activeSchedules.reduce((s, x) => s + (Number(x.amount) || 0), 0);
                    return (
                        <div className={`grid grid-cols-2 lg:grid-cols-4 ${isApp ? "gap-2.5" : "gap-4"}`}>
                            <div className="col-span-2 lg:col-span-1 relative overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-500 via-emerald-600 to-teal-600 text-white p-4 shadow-lg shadow-emerald-200/60">
                                <div className="absolute -right-6 -top-6 w-24 h-24 rounded-full bg-white/10" />
                                <p className="relative text-[11px] font-medium text-emerald-50/90 flex items-center gap-1.5">
                                    <TrendingUp className="w-3.5 h-3.5" /> Total Portofolio Aktif
                                </p>
                                <p className="relative text-xl lg:text-2xl font-bold mt-1 tracking-tight">Rp {formatRupiah(totalActive)}</p>
                                <p className="relative text-[11px] text-emerald-50/80 mt-0.5">{activeInvs.length} aset berjalan</p>
                            </div>
                            <div className="rounded-2xl bg-white border border-gray-100 shadow-sm p-4">
                                <p className="text-[11px] font-medium text-gray-500 flex items-center gap-1.5">
                                    <span className="w-5 h-5 rounded-md bg-indigo-50 text-indigo-600 flex items-center justify-center"><Sparkles className="w-3 h-3" /></span>
                                    Est. Bunga Bersih
                                </p>
                                <p className="text-base lg:text-lg font-bold text-indigo-700 mt-1.5">+Rp {formatRupiah(totalDepositsNetInterest)}</p>
                                <p className="text-[11px] text-gray-400 mt-0.5">{allDeposits.length} deposito • Pokok Rp {formatRupiah(totalDepositsAmount)}</p>
                            </div>
                            <div className={`rounded-2xl border shadow-sm p-4 ${upcomingDepositsCount > 0 ? "bg-amber-50 border-amber-200" : "bg-white border-gray-100"}`}>
                                <p className={`text-[11px] font-medium flex items-center gap-1.5 ${upcomingDepositsCount > 0 ? "text-amber-700" : "text-gray-500"}`}>
                                    <span className={`w-5 h-5 rounded-md flex items-center justify-center ${upcomingDepositsCount > 0 ? "bg-amber-100 text-amber-600" : "bg-gray-100 text-gray-500"}`}><Bell className="w-3 h-3" /></span>
                                    Cair ≤ 7 Hari
                                </p>
                                <p className={`text-base lg:text-lg font-bold mt-1.5 ${upcomingDepositsCount > 0 ? "text-amber-900" : "text-gray-700"}`}>
                                    {upcomingDepositsCount > 0 ? `${upcomingDepositsCount} deposito` : "Belum ada"}
                                </p>
                                <p className="text-[11px] text-gray-400 mt-0.5">Notif WA, Telegram &amp; Push</p>
                            </div>
                            <div className="rounded-2xl bg-white border border-gray-100 shadow-sm p-4">
                                <p className="text-[11px] font-medium text-gray-500 flex items-center gap-1.5">
                                    <span className="w-5 h-5 rounded-md bg-sky-50 text-sky-600 flex items-center justify-center"><Repeat className="w-3 h-3" /></span>
                                    Auto Transfer / Bln
                                </p>
                                <p className="text-base lg:text-lg font-bold text-gray-900 mt-1.5">Rp {formatRupiah(monthlyAuto)}</p>
                                <p className="text-[11px] text-gray-400 mt-0.5">{activeSchedules.length} jadwal aktif</p>
                            </div>
                        </div>
                    );
                })()}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6 items-start">
                    <div ref={invFormRef} className={`bg-white rounded-2xl shadow-sm border p-4 sm:p-6 lg:order-1 transition-colors ${editingInvId ? "border-emerald-300 ring-2 ring-emerald-500/10" : "border-gray-100"}`}>
                        <div className="flex items-center justify-between gap-3 mb-5">
                            <div className="flex items-center gap-3 min-w-0">
                                <span className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                                    <TrendingUp className="w-5 h-5" />
                                </span>
                                <div className="min-w-0">
                                    <h3 className="text-base lg:text-lg font-semibold text-gray-900 truncate">
                                        {editingInvId ? "Edit Portofolio / Deposito" : "Portofolio & Deposito"}
                                    </h3>
                                    <p className="text-xs text-gray-500 truncate">
                                        {editingInvId ? "Ubah detail lalu simpan perubahan" : "Catat deposito, reksa dana, saham, emas & lainnya"}
                                    </p>
                                </div>
                            </div>
                            {editingInvId && (
                                <button
                                    type="button"
                                    onClick={resetInvestmentForm}
                                    className="text-xs text-rose-500 hover:text-rose-700 flex items-center gap-1 bg-rose-50 px-2.5 py-1 rounded-full font-medium shrink-0"
                                >
                                    <XCircle className="w-3.5 h-3.5" /> Batal
                                </button>
                            )}
                        </div>

                        {/* Form Tambah / Edit Investasi & Deposito */}
                        <div className="grid grid-cols-2 gap-3 mb-2">
                            <input
                                value={invName}
                                onChange={(e) => setInvName(e.target.value)}
                                placeholder={invType === "Deposito" ? "Nama (cth: Deposito Jago 3 Bln)" : "Nama (cth: Reksa Dana Sucorinvest)"}
                                className="col-span-2 px-3 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 text-sm"
                            />
                            <div>
                                <label className="block text-[11px] text-gray-500 mb-1">Tipe</label>
                                <select
                                    value={invType}
                                    onChange={(e) => {
                                        const nextType = e.target.value;
                                        setInvType(nextType);
                                        if (nextType === "Deposito" && !DIGITAL_BANKS.includes(invPlatform)) {
                                            setInvPlatform("Jago");
                                            if (!editingInvId) setInvFundingAccount("Jago");
                                        }
                                    }}
                                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                >
                                    {INVESTMENT_TYPES.map((option) => (
                                        <option key={option} value={option}>{option}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[11px] text-gray-500 mb-1">{invType === "Deposito" ? "Bank Digital" : "Platform"}</label>
                                <select
                                    value={invPlatform}
                                    onChange={(e) => {
                                        const nextPlatform = e.target.value;
                                        setInvPlatform(nextPlatform);
                                        if (invType === "Deposito" && (!editingInvId || invFundingAccount === invPlatform)) {
                                            setInvFundingAccount(nextPlatform);
                                        }
                                    }}
                                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                                >
                                    {(invType === "Deposito" ? DIGITAL_BANKS : INVESTMENT_PLATFORMS).map((option) => (
                                        <option key={option} value={option}>{option}</option>
                                    ))}
                                </select>
                            </div>
                            <input
                                type="number"
                                value={invAmount}
                                onChange={(e) => setInvAmount(e.target.value === "" ? "" : Number(e.target.value))}
                                placeholder="Nominal (Rp)"
                                className={`${invType === "Deposito" ? "col-span-2" : ""} px-3 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 text-sm`}
                            />
                            {invType !== "Deposito" && (
                                <input
                                    type="number"
                                    value={invUnits}
                                    onChange={(e) => setInvUnits(e.target.value === "" ? "" : Number(e.target.value))}
                                    placeholder="Unit (opsional)"
                                    className="px-3 py-2 rounded-xl border border-gray-200 focus:outline-none text-sm"
                                />
                            )}

                            {/* Pengaturan Tanggal Mulai, Tenor, Bunga & Potong Saldo khusus Deposito */}
                            {invType === "Deposito" && (
                                <div className="col-span-2 space-y-2.5 p-3 rounded-xl bg-indigo-50/60 border border-indigo-100">
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-[11px] font-medium text-indigo-900 mb-1">Tanggal Mulai</label>
                                            <input
                                                type="date"
                                                value={invStartDate}
                                                onChange={(e) => setInvStartDate(e.target.value)}
                                                className="w-full px-2.5 py-2 rounded-xl border border-indigo-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[11px] font-medium text-indigo-900 mb-1">Bunga (% p.a.)</label>
                                            <input
                                                type="number"
                                                step="0.05"
                                                min="0"
                                                max="100"
                                                value={invInterestRate}
                                                onChange={(e) => setInvInterestRate(e.target.value)}
                                                placeholder="cth: 7.5"
                                                className="w-full px-2.5 py-2 rounded-xl border border-indigo-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-xs"
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-medium text-indigo-900 mb-1.5">Durasi / Tenor</label>
                                        <div className="grid grid-cols-5 gap-1.5">
                                            {DEPOSIT_TENORS.map((t) => (
                                                <button
                                                    key={t.value}
                                                    type="button"
                                                    onClick={() => setInvTenor(t.value)}
                                                    className={`py-2 px-1 rounded-xl text-[11px] font-semibold transition-all border ${invTenor === t.value
                                                        ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                                                        : "bg-white text-gray-700 border-gray-200 hover:bg-indigo-50"
                                                        }`}
                                                >
                                                    {t.shortLabel}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <label className="flex items-center gap-2 text-xs text-indigo-900 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={invTaxEnabled}
                                            onChange={(e) => setInvTaxEnabled(e.target.checked)}
                                            className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                                        />
                                        <span>Potong pajak bunga deposito 20% (estimasi bersih)</span>
                                    </label>

                                    <div className="space-y-1.5 pt-1 border-t border-indigo-100">
                                        <label className="flex items-center gap-2 text-xs text-indigo-900 cursor-pointer select-none">
                                            <input
                                                type="checkbox"
                                                checked={invDeductAccount}
                                                onChange={(e) => setInvDeductAccount(e.target.checked)}
                                                className="rounded border-indigo-300 text-emerald-600 focus:ring-emerald-500"
                                            />
                                            <span>Potong saldo otomatis dari akun</span>
                                        </label>
                                        {invDeductAccount && (
                                            <>
                                                <select
                                                    value={invFundingAccount}
                                                    onChange={(e) => setInvFundingAccount(e.target.value)}
                                                    className="w-full px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs text-gray-800"
                                                    aria-label="Akun sumber yang dipotong"
                                                >
                                                    {Array.from(new Set([invPlatform, ...DIGITAL_BANKS, ...ACCOUNT_OPTIONS])).map((acc) => (
                                                        <option key={acc} value={acc}>
                                                            {acc} (Saldo: Rp {formatRupiah(accountBalances[acc] || 0)})
                                                        </option>
                                                    ))}
                                                </select>
                                                {(() => {
                                                    const targetAcc = invFundingAccount || invPlatform;
                                                    const editingInv = editingInvId ? investments.find((i) => i.id === editingInvId) : null;
                                                    const prevDeducted = editingInv && editingInv.transactionId && editingInv.fundingAccount === targetAcc
                                                        ? Number(transactions.find((t) => t.id === editingInv.transactionId)?.amount || 0)
                                                        : 0;
                                                    const availableBal = Math.max(0, (accountBalances[targetAcc] || 0) + prevDeducted);
                                                    const reqAmt = Number(invAmount) || 0;
                                                    if (reqAmt > 0 && reqAmt > availableBal) {
                                                        return (
                                                            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                                                                Saldo <b>{targetAcc}</b> hanya <b>Rp {formatRupiah(availableBal)}</b> → dipotong jadi <b>Rp 0</b> (tidak minus). Pokok deposito tetap tercatat <b>Rp {formatRupiah(reqAmt)}</b> dan masuk kembali saat jatuh tempo.
                                                            </p>
                                                        );
                                                    }
                                                    return null;
                                                })()}
                                            </>
                                        )}
                                    </div>

                                    {(previewMaturityDate || previewInterest) && (
                                        <div className="text-xs bg-white rounded-xl p-3 border border-indigo-100 space-y-1">
                                            {previewMaturityDate && (
                                                <div className="flex items-center justify-between">
                                                    <span className="text-gray-600">Estimasi Cair:</span>
                                                    <span className="font-bold text-indigo-700">
                                                        {formatDateIndoShort(previewMaturityDate)}
                                                        {previewDaysLeft !== null && (
                                                            <span className="font-medium text-gray-500 ml-1">
                                                                ({previewDaysLeft === 0
                                                                    ? "hari ini"
                                                                    : previewDaysLeft > 0
                                                                        ? `${previewDaysLeft} hr lagi`
                                                                        : `lewat ${Math.abs(previewDaysLeft)} hr`})
                                                            </span>
                                                        )}
                                                    </span>
                                                </div>
                                            )}
                                            {previewInterest && (
                                                <>
                                                    <div className="flex items-center justify-between text-[11px] text-gray-500">
                                                        <span>Bunga kotor ({previewInterest.durationDays} hr)</span>
                                                        <span>+Rp {formatRupiah(previewInterest.grossInterest)}</span>
                                                    </div>
                                                    {previewInterest.taxRate > 0 && (
                                                        <div className="flex items-center justify-between text-[11px] text-rose-500">
                                                            <span>Pajak bunga ({previewInterest.taxRate}%)</span>
                                                            <span>-Rp {formatRupiah(previewInterest.taxAmount)}</span>
                                                        </div>
                                                    )}
                                                    <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-700">
                                                        <span>Bunga bersih</span>
                                                        <span>+Rp {formatRupiah(previewInterest.netInterest)}</span>
                                                    </div>
                                                    <div className="flex items-center justify-between pt-1 border-t border-gray-100 font-bold text-gray-900">
                                                        <span>Total Cair</span>
                                                        <span>Rp {formatRupiah(previewInterest.totalMaturityAmount)}</span>
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    )}
                                    <p className="text-[11px] text-indigo-700/80 flex items-center gap-1">
                                        <Bell className="w-3 h-3 shrink-0" />
                                        Pengingat cair otomatis dikirim H-3, H-1, & hari-H ke Telegram & PWA.
                                    </p>
                                </div>
                            )}

                            <button
                                onClick={saveInvestment}
                                disabled={invLoading}
                                className="col-span-2 py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl font-semibold text-sm transition-all shadow-sm disabled:opacity-70"
                            >
                                {invLoading ? "Menyimpan..." : editingInvId ? "Update Portofolio" : invType === "Deposito" ? "Simpan Deposito" : "Simpan Portofolio"}
                            </button>
                        </div>

                    </div>

                    {/* Daftar Aset */}
                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 sm:p-6 lg:col-span-2 lg:order-3">
                        <div className="flex items-center gap-3 mb-4">
                            <span className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                                <Wallet className="w-5 h-5" />
                            </span>
                            <div className="min-w-0">
                                <h3 className="text-base lg:text-lg font-semibold text-gray-900">Daftar Aset</h3>
                                <p className="text-xs text-gray-500">{filteredInvestments.length} dari {investments.length} aset ditampilkan</p>
                            </div>
                        </div>

                        {/* Filter Portofolio & Deposito */}
                        {investments.length > 0 && (
                            <div className="space-y-2.5 mb-4">
                                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                                    {["all", "Deposito", "Reksa Dana", "Saham", "Emas", "Crypto", "Obligasi", "Lainnya"]
                                        .filter((t) => t === "all" || t === "Deposito" || investments.some((i) => i.type === t))
                                        .map((t) => (
                                            <button
                                                key={t}
                                                type="button"
                                                onClick={() => {
                                                    setInvFilterType(t);
                                                    if (t !== "Deposito" && t !== "all") setInvFilterTenor("all");
                                                }}
                                                className={`px-3 py-1.5 rounded-full text-xs font-medium border whitespace-nowrap transition-colors ${invFilterType === t
                                                    ? "bg-gray-900 text-white border-gray-900"
                                                    : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                                    }`}
                                            >
                                                {t === "all" ? "Semua" : t}
                                            </button>
                                        ))}
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                    <select
                                        value={invFilterStatus}
                                        onChange={(e) => setInvFilterStatus(e.target.value)}
                                        className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs text-gray-700"
                                        aria-label="Filter Status Portofolio"
                                    >
                                        <option value="active">Aktif</option>
                                        <option value="settled">Sudah Cair</option>
                                        <option value="all">Semua Status</option>
                                    </select>
                                    <select
                                        value={invFilterPlatform}
                                        onChange={(e) => setInvFilterPlatform(e.target.value)}
                                        className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs text-gray-700"
                                        aria-label="Filter Bank Digital / Platform"
                                    >
                                        <option value="all">{invFilterType === "Deposito" ? "Semua Bank Digital" : "Semua Bank / Platform"}</option>
                                        {(invFilterType === "Deposito" ? availableDepositPlatforms : availableInvPlatforms).map((p) => (
                                            <option key={p} value={p}>{p}</option>
                                        ))}
                                    </select>
                                    {(invFilterType === "all" || invFilterType === "Deposito") && (
                                        <select
                                            value={invFilterTenor}
                                            onChange={(e) => setInvFilterTenor(e.target.value)}
                                            className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs text-gray-700"
                                            aria-label="Filter Tenor Deposito"
                                        >
                                            <option value="all">Semua Tenor</option>
                                            {DEPOSIT_TENORS.map((t) => (
                                                <option key={t.value} value={t.value}>{t.label}</option>
                                            ))}
                                        </select>
                                    )}
                                </div>

                                {(invFilterType !== "all" || invFilterPlatform !== "all" || invFilterTenor !== "all" || invFilterStatus !== "active") && (
                                    <div className="flex items-center justify-between text-xs text-gray-500 px-1">
                                        <span>
                                            Menampilkan <b className="text-gray-800">{filteredInvestments.length}</b> aset • <b className="text-emerald-700">Rp {formatRupiah(filteredTotalAmount)}</b>
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => { setInvFilterType("all"); setInvFilterPlatform("all"); setInvFilterTenor("all"); setInvFilterStatus("active"); }}
                                            className="text-indigo-600 hover:underline font-medium"
                                        >
                                            Reset
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {investments.length === 0 ? (
                            <p className="text-sm text-gray-400 text-center py-4">Belum ada portofolio. Tambahkan Deposito (Jago, Bank Saqu, Krom, dll), Bibit, Stockbit, atau emas di atas.</p>
                        ) : filteredInvestments.length === 0 ? (
                            <p className="text-sm text-gray-400 text-center py-4">Tidak ada aset yang cocok dengan filter ini.</p>
                        ) : (
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                {filteredInvestments.map((inves) => {
                                    const isDeposit = inves.type === "Deposito";
                                    const daysLeft = isDeposit ? getDaysUntilMaturity(inves.maturityDate) : null;
                                    const interestInfo = isDeposit
                                        ? calculateDepositInterest({
                                            amount: inves.amount,
                                            interestRate: inves.interestRate,
                                            startDate: inves.startDate,
                                            maturityDate: inves.maturityDate,
                                            tenor: inves.tenor,
                                            taxRate: inves.taxRate,
                                        })
                                        : null;
                                    let statusClass = "bg-gray-100 text-gray-600";
                                    let statusLabel = "";
                                    if (isDeposit) {
                                        if (daysLeft === null) {
                                            statusClass = "bg-amber-100 text-amber-800";
                                            statusLabel = "Atur tgl mulai & tenor";
                                        } else if (inves.maturedAt) {
                                            statusClass = "bg-emerald-100 text-emerald-800";
                                            statusLabel = `Sudah cair • Masuk ke ${inves.fundingAccount || inves.platform}`;
                                        } else if (daysLeft < 0) {
                                            statusClass = "bg-slate-200 text-slate-700";
                                            statusLabel = `Sudah cair (${Math.abs(daysLeft)} hr lalu)`;
                                        } else if (daysLeft === 0) {
                                            statusClass = "bg-emerald-100 text-emerald-800";
                                            statusLabel = "Cair hari ini!";
                                        } else if (daysLeft === 1) {
                                            statusClass = "bg-amber-100 text-amber-800";
                                            statusLabel = "Cair besok!";
                                        } else if (daysLeft <= 3) {
                                            statusClass = "bg-orange-100 text-orange-800";
                                            statusLabel = `Cair ${daysLeft} hr lagi`;
                                        } else {
                                            statusClass = "bg-indigo-100 text-indigo-700";
                                            statusLabel = `Cair ${daysLeft} hr lagi`;
                                        }
                                    }

                                    return (
                                        <div key={inves.id} className={`rounded-2xl border p-3.5 sm:p-4 transition-shadow hover:shadow-md ${daysLeft !== null && daysLeft >= 0 && daysLeft <= 3 ? "bg-amber-50/70 border-amber-200" : "bg-white border-gray-100 shadow-sm"}`}>
                                            <div className="flex items-start justify-between gap-3">
                                                <div className="min-w-0 flex-1">
                                                    <p className="font-semibold text-gray-900 text-sm sm:text-[15px] truncate">{inves.name}</p>
                                                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${getAccountColor(inves.platform)}`}>
                                                            {inves.platform}
                                                        </span>
                                                        <span className="text-[11px] text-gray-500">
                                                            {inves.type}{inves.units ? ` • ${inves.units} unit` : ""}{inves.tenor ? ` • ${getTenorLabel(inves.tenor)}` : ""}
                                                        </span>
                                                        {isDeposit && inves.interestRate ? (
                                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                                                                {inves.interestRate}% p.a.
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <p className="text-[10px] uppercase tracking-wide text-gray-400">Pokok</p>
                                                    <p className="font-bold text-emerald-600 text-sm sm:text-base">Rp {formatRupiah(inves.amount)}</p>
                                                </div>
                                            </div>

                                            {isDeposit && interestInfo && (
                                                <div className="mt-3 grid grid-cols-2 gap-2">
                                                    <div className="rounded-xl bg-emerald-50 px-3 py-2">
                                                        <p className="text-[10px] text-emerald-700">
                                                            Bunga bersih{interestInfo.taxRate > 0 ? ` (pajak ${interestInfo.taxRate}%)` : ""}
                                                        </p>
                                                        <p className="text-xs font-bold text-emerald-800">+Rp {formatRupiah(interestInfo.netInterest)}</p>
                                                    </div>
                                                    <div className="rounded-xl bg-gray-50 px-3 py-2">
                                                        <p className="text-[10px] text-gray-500">Total cair</p>
                                                        <p className="text-xs font-bold text-gray-900">Rp {formatRupiah(interestInfo.totalMaturityAmount)}</p>
                                                    </div>
                                                </div>
                                            )}

                                            {isDeposit && (
                                                <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                                                    {inves.startDate && inves.maturityDate && (
                                                        <span className="text-[11px] text-gray-600 flex items-center gap-1">
                                                            <Calendar className="w-3 h-3" />
                                                            {formatDateIndoShort(inves.startDate)} → <b>{formatDateIndoShort(inves.maturityDate)}</b>
                                                        </span>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => daysLeft === null ? handleEditInvestment(inves) : undefined}
                                                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${statusClass} ${daysLeft === null ? "underline cursor-pointer" : "cursor-default"}`}
                                                    >
                                                        {statusLabel}
                                                    </button>
                                                    {inves.transactionId && inves.fundingAccount && (
                                                        <span className="text-[10px] text-gray-500">
                                                            • Terpotong dari {inves.fundingAccount}
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-end gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => handleEditInvestment(inves)}
                                                    className="px-2.5 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors flex items-center gap-1"
                                                    title="Edit / Atur Tanggal, Tenor & Bunga"
                                                    aria-label={`Edit ${inves.name}`}
                                                >
                                                    <Pencil className="w-3.5 h-3.5" /> Edit
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const hasLinkedTx = Boolean(inves.transactionId || inves.payoutTransactionId || inves.interestTransactionId);
                                                        const msg = hasLinkedTx
                                                            ? "Hapus portofolio ini? Transaksi potong saldo / pencairan terkait juga akan dihapus agar saldo tetap akurat."
                                                            : "Hapus portofolio ini?";
                                                        if (confirm(msg)) {
                                                            fetch(`/api/investments/${inves.id}`, { method: "DELETE" }).then(async (res) => {
                                                                if (res.ok) {
                                                                    setInvestments(investments.filter((item) => item.id !== inves.id));
                                                                    if (hasLinkedTx) await refreshTransactions();
                                                                }
                                                            });
                                                        }
                                                    }}
                                                    className="px-2.5 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-50 rounded-lg transition-colors flex items-center gap-1"
                                                    title="Hapus"
                                                    aria-label={`Hapus ${inves.name}`}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" /> Hapus
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className={`bg-white rounded-2xl shadow-sm border p-4 sm:p-6 lg:order-2 transition-colors ${editingSchId ? "border-indigo-300 ring-2 ring-indigo-500/10" : "border-gray-100"}`}>
                        <div className="flex items-center justify-between gap-3 mb-5">
                            <div className="flex items-center gap-3 min-w-0">
                                <span className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                                    <Repeat className="w-5 h-5" />
                                </span>
                                <div className="min-w-0">
                                    <h3 className="text-base lg:text-lg font-semibold text-gray-900 truncate">
                                        {editingSchId ? "Edit Auto Transfer" : "Auto Transfer Rutin"}
                                    </h3>
                                    <p className="text-xs text-gray-500">
                                        Catat transfer bulanan otomatis + notif WA, Telegram &amp; Push
                                    </p>
                                </div>
                            </div>
                            {editingSchId && (
                                <button
                                    type="button"
                                    onClick={resetScheduleForm}
                                    className="text-xs text-rose-500 hover:text-rose-700 flex items-center gap-1 bg-rose-50 px-2.5 py-1 rounded-full font-medium shrink-0"
                                >
                                    <XCircle className="w-3.5 h-3.5" /> Batal
                                </button>
                            )}
                        </div>

                        {/* Mode Toggle */}
                        <div className="grid grid-cols-2 gap-1 bg-gray-100 p-1 rounded-xl mb-4">
                            <button
                                type="button"
                                onClick={() => {
                                    setSchType("internal");
                                    if (!allAccounts.includes(schTo)) setSchTo(allAccounts.find((a) => a !== schFrom) || "Bibit");
                                }}
                                className={`py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${schType === "internal" ? "bg-white text-indigo-700 shadow-sm" : "text-gray-500 hover:text-gray-700"}`}
                            >
                                <Repeat className="w-3.5 h-3.5" /> Antar Akun
                            </button>
                            <button
                                type="button"
                                onClick={() => setSchType("external")}
                                className={`py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${schType === "external" ? "bg-white text-indigo-700 shadow-sm" : "text-gray-500 hover:text-gray-700"}`}
                            >
                                <ArrowUpCircle className="w-3.5 h-3.5" /> Transfer Keluar
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-3 mb-4">
                            {schType === "external" && (
                                <div className="col-span-2">
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">
                                        Nama / Catatan <span className="text-rose-500">*</span>
                                    </label>
                                    <input
                                        value={schName}
                                        onChange={(e) => setSchName(e.target.value)}
                                        placeholder="Wajib diisi (cth: Kirim ortu / Bayar kost)"
                                        required
                                        className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 text-sm"
                                    />
                                </div>
                            )}
                            <div>
                                <label className="block text-[11px] font-medium text-gray-600 mb-1">Dari Akun</label>
                                <select value={schFrom} onChange={(e) => setSchFrom(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20">
                                    {allAccounts.map((option) => (<option key={option} value={option}>{option}</option>))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[11px] font-medium text-gray-600 mb-1">
                                    {schType === "internal" ? "Ke Akun" : "Tujuan"}
                                </label>
                                {schType === "internal" ? (
                                    <select value={schTo} onChange={(e) => setSchTo(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20">
                                        {allAccounts.map((option) => (<option key={option} value={option}>{option}</option>))}
                                    </select>
                                ) : (
                                    <input
                                        value={schTo}
                                        onChange={(e) => setSchTo(e.target.value)}
                                        placeholder="cth: Ibu / Pemilik Kost"
                                        className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 text-sm"
                                    />
                                )}
                            </div>
                            <div>
                                <label className="block text-[11px] font-medium text-gray-600 mb-1">Nominal (Rp)</label>
                                <input
                                    type="number"
                                    value={schAmount}
                                    onChange={(e) => setSchAmount(e.target.value === "" ? "" : Number(e.target.value))}
                                    placeholder="500000"
                                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] font-medium text-gray-600 mb-1">Setiap Tanggal</label>
                                <select value={schDay} onChange={(e) => setSchDay(Number(e.target.value))} className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20">
                                    {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
                                        <option key={day} value={day}>Tanggal {day}{day >= 29 ? " (akhir bln)" : ""}</option>
                                    ))}
                                </select>
                            </div>
                            {schType === "external" && (
                                <div className="col-span-2">
                                    <label className="block text-[11px] font-medium text-gray-600 mb-1">Kategori Pengeluaran</label>
                                    <select value={schCategory} onChange={(e) => setSchCategory(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20">
                                        {CATEGORY_OPTIONS.map((c) => (
                                            <option key={c.name} value={c.name}>{c.icon} {c.name}</option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            {!editingSchId && schDay <= todayWibDay && (
                                <label className="col-span-2 flex items-start gap-2 text-xs text-gray-700 bg-indigo-50/70 border border-indigo-100 rounded-xl px-3 py-2.5 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={schRunThisMonth}
                                        onChange={(e) => setSchRunThisMonth(e.target.checked)}
                                        className="mt-0.5 w-3.5 h-3.5 accent-indigo-600 rounded"
                                    />
                                    <span>
                                        Tanggal {schDay} sudah tiba bulan ini. Centang untuk{" "}
                                        <span className="font-semibold text-indigo-800">jalankan juga untuk bulan ini sekarang</span>{" "}
                                        (kalau tidak, mulai bulan depan).
                                    </span>
                                </label>
                            )}
                            {schFeedback && (
                                <p className="col-span-2 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl px-3 py-2">
                                    {schFeedback}
                                </p>
                            )}
                            <button
                                onClick={saveSchedule}
                                disabled={schLoading}
                                className="col-span-2 py-3 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white rounded-xl font-semibold text-sm transition-all shadow-sm disabled:opacity-70"
                            >
                                {schLoading ? "Menyimpan..." : editingSchId ? "Simpan Perubahan" : "Simpan Auto Transfer"}
                            </button>
                        </div>

                        <div className="flex items-center justify-between mb-3 pt-4 border-t border-gray-100">
                            <p className="text-sm font-semibold text-gray-800">Jadwal Kamu</p>
                            <span className="text-[11px] font-medium text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full">{schedules.length} jadwal</span>
                        </div>

                        {schedules.length === 0 ? (
                            <div className="text-center py-6 px-4 rounded-2xl border border-dashed border-gray-200 bg-gray-50/50">
                                <Repeat className="w-7 h-7 text-gray-300 mx-auto mb-2" />
                                <p className="text-sm text-gray-500">Belum ada jadwal auto transfer.</p>
                                <p className="text-xs text-gray-400 mt-0.5">Buat jadwal rutin seperti Jago → Bibit atau kirim bulanan.</p>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {schedules.map((schedule) => {
                                    const isExternal = schedule.transferType === "external";
                                    const ranThisMonth = schedule.lastRunPeriod === currentWibPeriodKey;
                                    const isDefaultName = schedule.name === `${schedule.fromAccount} → ${schedule.toAccount}`;
                                    return (
                                        <div
                                            key={schedule.id}
                                            className={`rounded-2xl border p-3.5 transition-all ${schedule.active ? "bg-white border-gray-100 shadow-sm hover:shadow-md" : "bg-gray-50/60 border-dashed border-gray-200 opacity-80"}`}
                                        >
                                            <div className="flex items-start gap-3">
                                                <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isExternal ? "bg-amber-100 text-amber-600" : "bg-indigo-100 text-indigo-600"}`}>
                                                    {isExternal ? <ArrowUpCircle className="w-4.5 h-4.5" /> : <Repeat className="w-4.5 h-4.5" />}
                                                </span>
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-start justify-between gap-2">
                                                        <p className="font-semibold text-gray-900 text-sm truncate">{schedule.name}</p>
                                                        <p className="font-bold text-gray-900 text-sm shrink-0">Rp {formatRupiah(schedule.amount)}</p>
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${isExternal ? "bg-amber-100 text-amber-800" : "bg-indigo-100 text-indigo-700"}`}>
                                                            {isExternal ? "Keluar" : "Antar Akun"}
                                                        </span>
                                                        {!schedule.active ? (
                                                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-200 text-gray-600">Nonaktif</span>
                                                        ) : ranThisMonth ? (
                                                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">✓ Jalan bulan ini</span>
                                                        ) : (
                                                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">Menunggu tgl {schedule.dayOfMonth}</span>
                                                        )}
                                                        <span className="text-[11px] text-gray-500 flex items-center gap-1">
                                                            <Calendar className="w-3 h-3" /> Setiap tgl {schedule.dayOfMonth}
                                                        </span>
                                                    </div>
                                                    {!isDefaultName && (
                                                        <p className="text-[11px] text-gray-500 mt-1.5">
                                                            {schedule.fromAccount} → <span className="font-medium text-gray-700">{schedule.toAccount}</span>
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="mt-3 pt-2.5 border-t border-gray-100 flex flex-wrap items-center justify-end gap-1.5">
                                                {schedule.active && !ranThisMonth && (
                                                    <button
                                                        onClick={() => runScheduleNow(schedule)}
                                                        disabled={runningSchId === schedule.id}
                                                        className="px-2.5 py-1.5 text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg transition-colors disabled:opacity-50 flex items-center gap-1"
                                                        title="Jalankan sekarang untuk bulan ini"
                                                    >
                                                        <Play className="w-3 h-3" /> {runningSchId === schedule.id ? "..." : "Jalankan"}
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => toggleScheduleActive(schedule)}
                                                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center gap-1 ${schedule.active ? "text-amber-600 hover:bg-amber-50" : "text-emerald-600 hover:bg-emerald-50"}`}
                                                    title={schedule.active ? "Pause jadwal" : "Aktifkan jadwal"}
                                                >
                                                    {schedule.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                                    {schedule.active ? "Pause" : "Aktifkan"}
                                                </button>
                                                <button
                                                    onClick={() => startEditSchedule(schedule)}
                                                    className="px-2.5 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors flex items-center gap-1"
                                                    title="Edit"
                                                >
                                                    <Pencil className="w-3.5 h-3.5" /> Edit
                                                </button>
                                                <button
                                                    onClick={() => deleteSchedule(schedule.id)}
                                                    className="px-2.5 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-50 rounded-lg transition-colors flex items-center gap-1"
                                                    title="Hapus"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" /> Hapus
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>

                </div>
                {/* Profile tab */}
                <div className={`max-w-xl w-full mx-auto space-y-3 ${isApp && tab === "profile" ? "" : "hidden"}`}>
                    <div className="overflow-hidden bg-white rounded-2xl border border-gray-100 shadow-sm">
                        <div className="h-20 bg-gradient-to-r from-indigo-600 via-purple-600 to-violet-600" />
                        <div className="px-4 pb-4">
                            <div className="-mt-8 mb-2.5 w-16 h-16 rounded-full bg-white p-1 shadow-md flex items-center justify-center shrink-0">
                                <UserButton
                                    afterSignOutUrl="/"
                                    appearance={{
                                        elements: {
                                            rootBox: "w-14 h-14",
                                            userButtonTrigger: "w-14 h-14 rounded-full focus:shadow-none",
                                            avatarBox: "w-14 h-14",
                                        },
                                    }}
                                />
                            </div>
                            <p className="font-bold text-gray-900 text-lg leading-tight truncate">{user?.fullName || user?.username || "Pengguna"}</p>
                            <p className="text-sm text-gray-500 truncate">{user?.primaryEmailAddress?.emailAddress}</p>
                            <p className="mt-3 text-xs text-indigo-600 bg-indigo-50 rounded-xl px-3 py-2">Ketuk avatar untuk kelola akun atau keluar.</p>
                        </div>
                    </div>
                    <button onClick={() => setShowAccountSettingsModal(true)} className="w-full bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-3 text-left">
                        <span className="w-10 h-10 rounded-xl bg-indigo-50 flex items-center justify-center"><Settings2 className="w-5 h-5 text-indigo-600" /></span>
                        <span className="flex-1"><span className="block font-medium text-gray-900">Bunga & Admin Akun</span><span className="block text-xs text-gray-500">Atur bunga harian/bulanan bank digital &amp; admin bank</span></span>
                        <ChevronDown className="w-4 h-4 text-gray-400 -rotate-90" />
                    </button>
                    <button onClick={() => setShowTelegramModal(true)} className="w-full bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-3 text-left">
                        <span className="w-10 h-10 rounded-xl bg-sky-50 flex items-center justify-center"><Send className="w-5 h-5 text-sky-500" /></span>
                        <span className="flex-1"><span className="block font-medium text-gray-900">Bot Telegram</span><span className="block text-xs text-gray-500">Sambungkan akun ke bot Telegram</span></span>
                        <ChevronDown className="w-4 h-4 text-gray-400 -rotate-90" />
                    </button>
                    <button onClick={() => setShowWhatsappModal(true)} className="w-full bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-3 text-left">
                        <span className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center"><MessageCircle className="w-5 h-5 text-emerald-600" /></span>
                        <span className="flex-1"><span className="block font-medium text-gray-900">Notifikasi WhatsApp</span><span className="block text-xs text-gray-500">Notif pencairan deposito &amp; auto transfer via Fonnte</span></span>
                        <ChevronDown className="w-4 h-4 text-gray-400 -rotate-90" />
                    </button>
                    {notifState !== "unsupported" && (
                        <button onClick={toggleNotifications} disabled={notifBusy || notifState === "denied"} className="w-full bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-3 text-left disabled:opacity-70">
                            <span className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center"><Bell className="w-5 h-5 text-amber-500" /></span>
                            <span className="flex-1">
                                <span className="block font-medium text-gray-900">Notifikasi Pengingat</span>
                                <span className="block text-xs text-gray-500">{notifState === "denied" ? "Diblokir. Aktifkan izin notifikasi di pengaturan HP" : "Ingatkan jadwal transfer & deposito cair (H-3, H-1, hari-H)"}</span>
                            </span>
                            <span className={`w-11 h-6 rounded-full p-0.5 transition-colors ${notifState === "on" ? "bg-indigo-600" : "bg-gray-300"}`}>
                                <span className={`block w-5 h-5 rounded-full bg-white transition-transform ${notifState === "on" ? "translate-x-5" : ""}`} />
                            </span>
                        </button>
                    )}
                    <a href="https://trakteer.id/michail.kx" target="_blank" rel="noopener noreferrer" className="w-full bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-3">
                        <span className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center"><Coffee className="w-5 h-5 text-rose-500" /></span>
                        <span className="flex-1"><span className="block font-medium text-gray-900">Traktir Kopi</span><span className="block text-xs text-gray-500">Dukung pengembangan Budgetly ☕</span></span>
                        <ChevronDown className="w-4 h-4 text-gray-400 -rotate-90" />
                    </a>
                </div>
                <div className={isApp ? "grid grid-cols-1 gap-8" : "grid grid-cols-1 lg:grid-cols-3 gap-8"}>

                    {/* Left Column: Input Form */}
                    <div className={isApp ? `max-w-xl w-full mx-auto space-y-6 ${tab === "add" ? "" : "hidden"}` : "lg:col-span-1 space-y-6"}>
                        <div className={`bg-white rounded-2xl shadow-sm border p-6 transition-colors ${editingId ? 'border-indigo-300 ring-2 ring-indigo-500/10' : 'border-gray-100'}`}>

                            <div className="flex justify-between items-center mb-4">
                                <h3 className="text-lg font-semibold text-gray-800 flex items-center gap-2">
                                    {editingId ? <Pencil className="w-5 h-5 text-indigo-600" /> : <PlusCircle className="w-5 h-5 text-indigo-600" />}
                                    {editingId ? "Edit Transaksi" : "Tambah Transaksi"}
                                </h3>
                                <div className="flex items-center gap-2">
                                    {!editingId && (
                                        <button
                                            onClick={() => setShowScanModal(true)}
                                            className="text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-full transition-all font-medium border border-indigo-100 shadow-sm"
                                            title="Scan struk/invoice"
                                        >
                                            <ScanLine className="w-3.5 h-3.5" />
                                            Scan Struk
                                        </button>
                                    )}
                                    {editingId && (
                                        <button onClick={resetForm} className="text-xs text-rose-500 hover:text-rose-700 flex items-center gap-1 bg-rose-50 px-2 py-1 rounded-full">
                                            <XCircle className="w-3 h-3" /> Batal
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Tanggal</label>
                                    <input
                                        type="date"
                                        value={date}
                                        onChange={(e) => setDate(e.target.value)}
                                        className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Deskripsi</label>
                                    <input
                                        type="text"
                                        placeholder="Cth: Beli Kopi"
                                        value={description}
                                        onChange={(e) => setDescription(e.target.value)}
                                        className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Nominal (Rp)</label>
                                    <input
                                        type="number"
                                        placeholder="0"
                                        value={amount}
                                        onChange={(e) => setAmount(Number(e.target.value))}
                                        className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Akun / Sumber Dana</label>
                                    <div className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setShowAccountDropdown(!showAccountDropdown)}
                                            className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm bg-white flex justify-between items-center"
                                        >
                                            <span className={account ? "text-gray-900" : "text-gray-400"}>
                                                {account || "Pilih Akun"}
                                            </span>
                                            <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${showAccountDropdown ? "rotate-180" : ""}`} />
                                        </button>

                                        {showAccountDropdown && (
                                            <div className="absolute z-20 w-full mt-2 bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                                <div className="p-2 border-b border-gray-50 bg-gray-50/50">
                                                    <div className="relative">
                                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                                        <input
                                                            type="text"
                                                            placeholder="Cari akun..."
                                                            value={accountSearch}
                                                            onChange={(e) => setAccountSearch(e.target.value)}
                                                            className="w-full pl-9 pr-4 py-2 rounded-lg bg-white border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 text-sm"
                                                            autoFocus
                                                        />
                                                    </div>
                                                </div>
                                                <div className="max-h-60 overflow-y-auto p-1 py-2">
                                                    {ACCOUNT_OPTIONS.filter(opt =>
                                                        opt.toLowerCase().includes(accountSearch.toLowerCase())
                                                    ).map((opt) => (
                                                        <button
                                                            key={opt}
                                                            type="button"
                                                            onClick={() => {
                                                                setAccount(opt);
                                                                setShowAccountDropdown(false);
                                                                setAccountSearch("");
                                                            }}
                                                            className="w-full px-4 py-2 text-sm text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                        >
                                                            <div className="flex items-center gap-3">
                                                                <div className={`w-2 h-2 rounded-full ${getAccountColor(opt).split(' ')[0]}`} />
                                                                <span className={account === opt ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                                    {opt}
                                                                </span>
                                                            </div>
                                                            {account === opt && <Check className="w-4 h-4 text-indigo-600" />}
                                                        </button>
                                                    ))}
                                                    {ACCOUNT_OPTIONS.filter(opt =>
                                                        opt.toLowerCase().includes(accountSearch.toLowerCase())
                                                    ).length === 0 && (
                                                            <div className="p-2 space-y-2">
                                                                <div className="px-4 py-3 text-center text-gray-400 text-xs italic">
                                                                    Akun tidak ditemukan
                                                                </div>
                                                                {accountSearch.trim() !== "" && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => {
                                                                            setAccount("Lainnya");
                                                                            setCustomAccount(accountSearch);
                                                                            setShowAccountDropdown(false);
                                                                            setAccountSearch("");
                                                                        }}
                                                                        className="w-full px-4 py-3 text-sm text-left bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl flex items-center gap-3 transition-colors font-medium border border-indigo-100"
                                                                    >
                                                                        <Plus className="w-4 h-4" />
                                                                        <span>Tambah &quot;{accountSearch}&quot;</span>
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Handle Click Outside (Simple version via overlay) */}
                                    {showAccountDropdown && (
                                        <div
                                            className="fixed inset-0 z-10"
                                            onClick={() => {
                                                setShowAccountDropdown(false);
                                                setAccountSearch("");
                                            }}
                                        />
                                    )}

                                    {account === "Lainnya" && (
                                        <input
                                            type="text"
                                            placeholder="Masukkan nama bank/e-wallet"
                                            value={customAccount}
                                            onChange={(e) => setCustomAccount(e.target.value)}
                                            className="w-full mt-2 px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm"
                                        />
                                    )}
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Kategori</label>
                                    <div className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setShowCategoryDropdown(!showCategoryDropdown)}
                                            className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm bg-white flex justify-between items-center"
                                        >
                                            <span className={category ? "text-gray-900" : "text-gray-400"}>
                                                {CATEGORY_OPTIONS.find(c => c.name === category)?.icon || "🏷️"} {category || "Pilih Kategori"}
                                            </span>
                                            <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${showCategoryDropdown ? "rotate-180" : ""}`} />
                                        </button>

                                        {showCategoryDropdown && (
                                            <div className="absolute z-20 w-full mt-2 bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                                <div className="p-2 border-b border-gray-50 bg-gray-50/50">
                                                    <div className="relative">
                                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                                        <input
                                                            type="text"
                                                            placeholder="Cari kategori..."
                                                            value={categorySearch}
                                                            onChange={(e) => setCategorySearch(e.target.value)}
                                                            className="w-full pl-9 pr-4 py-2 rounded-lg bg-white border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 text-sm"
                                                            autoFocus
                                                        />
                                                    </div>
                                                </div>
                                                <div className="max-h-60 overflow-y-auto p-1 py-2">
                                                    {CATEGORY_OPTIONS.filter(opt =>
                                                        opt.name.toLowerCase().includes(categorySearch.toLowerCase())
                                                    ).map((opt) => (
                                                        <button
                                                            key={opt.name}
                                                            type="button"
                                                            onClick={() => {
                                                                setCategory(opt.name);
                                                                setShowCategoryDropdown(false);
                                                                setCategorySearch("");
                                                            }}
                                                            className="w-full px-4 py-2 text-sm text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                        >
                                                            <div className="flex items-center gap-3">
                                                                <span className="text-lg">{opt.icon}</span>
                                                                <span className={category === opt.name ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                                    {opt.name}
                                                                </span>
                                                            </div>
                                                            {category === opt.name && <Check className="w-4 h-4 text-indigo-600" />}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Overlay for Click Outside */}
                                    {showCategoryDropdown && (
                                        <div
                                            className="fixed inset-0 z-10"
                                            onClick={() => {
                                                setShowCategoryDropdown(false);
                                                setCategorySearch("");
                                            }}
                                        />
                                    )}

                                    {category === "Lainnya" && (
                                        <input
                                            type="text"
                                            placeholder="Masukkan nama kategori baru"
                                            value={customCategory}
                                            onChange={(e) => setCustomCategory(e.target.value)}
                                            className="w-full mt-2 px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-sm"
                                        />
                                    )}
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Tipe</label>
                                    <div className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-xl">
                                        <button
                                            onClick={() => setType("income")}
                                            className={`py-2 px-4 rounded-lg text-sm font-medium transition-all ${type === "income"
                                                ? "bg-white text-indigo-600 shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Pemasukan
                                        </button>
                                        <button
                                            onClick={() => setType("expense")}
                                            className={`py-2 px-4 rounded-lg text-sm font-medium transition-all ${type === "expense"
                                                ? "bg-white text-rose-600 shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Pengeluaran
                                        </button>
                                    </div>
                                </div>
                                <button
                                    onClick={saveTransaction}
                                    disabled={loading}
                                    className={`w-full py-3 text-white rounded-xl font-medium shadow-lg transition-all active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed flex justify-center items-center gap-2 ${editingId
                                        ? "bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200"
                                        : "bg-indigo-600 hover:bg-indigo-700 shadow-indigo-200"
                                        }`}
                                >
                                    {loading ? "Menyimpan..." : (editingId ? "Update Transaksi" : "Simpan Transaksi")}
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Right Column: List & History */}
                    <div className={isApp ? `space-y-4 ${tab === "history" ? "" : "hidden"}` : "lg:col-span-2 space-y-6"}>
                        <div className={`bg-white rounded-2xl shadow-sm border border-gray-100 ${isApp ? "p-3 min-h-0" : "p-6 min-h-[500px]"}`}>
                            <div className={`flex flex-col lg:flex-row lg:items-center justify-between ${isApp ? "gap-3 mb-4" : "gap-4 mb-8"}`}>
                                <h3 className="text-lg font-semibold text-gray-800 flex items-center gap-2 shrink-0">
                                    <History className="w-5 h-5 text-indigo-600" />
                                    Riwayat Transaksi
                                </h3>
                                <div className="flex items-center gap-2 w-full lg:w-auto justify-start lg:justify-end flex-wrap">
                                    {/* Account Filter Dropdown (Searchable) */}
                                    <div className="relative shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => setShowHistoryAccountDropdown(!showHistoryAccountDropdown)}
                                            className="px-3 py-2 h-[34px] rounded-full text-xs font-medium border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 outline-none focus:ring-2 focus:ring-indigo-500/20 flex items-center gap-2 whitespace-nowrap"
                                        >
                                            <Wallet className="w-3 h-3" />
                                            {activeAccountFilter === "all" ? "Semua Akun" : activeAccountFilter}
                                            <ChevronDown className={`w-3 h-3 transition-transform ${showHistoryAccountDropdown ? "rotate-180" : ""}`} />
                                        </button>

                                        {showHistoryAccountDropdown && (
                                            <div className="absolute z-20 left-0 lg:right-0 mt-2 w-60 bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                                <div className="p-2 border-b border-gray-50 bg-gray-50/50">
                                                    <div className="relative">
                                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400" />
                                                        <input
                                                            type="text"
                                                            placeholder="Cari akun..."
                                                            value={historyAccountSearch}
                                                            onChange={(e) => setHistoryAccountSearch(e.target.value)}
                                                            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 text-xs"
                                                            autoFocus
                                                        />
                                                    </div>
                                                </div>
                                                <div className="max-h-60 overflow-y-auto p-1 py-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setActiveAccountFilter("all");
                                                            setShowHistoryAccountDropdown(false);
                                                            setHistoryAccountSearch("");
                                                        }}
                                                        className="w-full px-3 py-2 text-xs text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                    >
                                                        <span className={activeAccountFilter === "all" ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                            Semua Akun
                                                        </span>
                                                        {activeAccountFilter === "all" && <Check className="w-3 h-3 text-indigo-600" />}
                                                    </button>
                                                    {allAccounts.filter(acc =>
                                                        acc.toLowerCase().includes(historyAccountSearch.toLowerCase())
                                                    ).map((acc) => (
                                                        <button
                                                            key={acc}
                                                            type="button"
                                                            onClick={() => {
                                                                setActiveAccountFilter(acc);
                                                                setShowHistoryAccountDropdown(false);
                                                                setHistoryAccountSearch("");
                                                            }}
                                                            className="w-full px-3 py-2 text-xs text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                        >
                                                            <div className="flex items-center gap-2">
                                                                <div className={`w-1.5 h-1.5 rounded-full ${getAccountColor(acc).split(' ')[0]}`} />
                                                                <span className={activeAccountFilter === acc ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                                    {acc}
                                                                </span>
                                                            </div>
                                                            {activeAccountFilter === acc && <Check className="w-3 h-3 text-indigo-600" />}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Overlay for Click Outside */}
                                    {showHistoryAccountDropdown && (
                                        <div
                                            className="fixed inset-0 z-10"
                                            onClick={() => {
                                                setShowHistoryAccountDropdown(false);
                                                setHistoryAccountSearch("");
                                            }}
                                        />
                                    )}

                                    {/* Category Filter Dropdown (Searchable) */}
                                    <div className="relative shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => setShowHistoryCategoryDropdown(!showHistoryCategoryDropdown)}
                                            className="px-3 py-2 h-[34px] rounded-full text-xs font-medium border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 outline-none focus:ring-2 focus:ring-indigo-500/20 flex items-center gap-2 whitespace-nowrap"
                                        >
                                            <Tag className="w-3 h-3" />
                                            {activeCategoryFilter === "all" ? "Semua Kategori" : activeCategoryFilter}
                                            <ChevronDown className={`w-3 h-3 transition-transform ${showHistoryCategoryDropdown ? "rotate-180" : ""}`} />
                                        </button>

                                        {showHistoryCategoryDropdown && (
                                            <div className="absolute z-20 left-0 lg:right-0 mt-2 w-60 bg-white rounded-2xl border border-gray-100 shadow-xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                                <div className="p-2 border-b border-gray-50 bg-gray-50/50">
                                                    <div className="relative">
                                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400" />
                                                        <input
                                                            type="text"
                                                            placeholder="Cari kategori..."
                                                            value={historyCategorySearch}
                                                            onChange={(e) => setHistoryCategorySearch(e.target.value)}
                                                            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-white border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 text-xs"
                                                            autoFocus
                                                        />
                                                    </div>
                                                </div>
                                                <div className="max-h-60 overflow-y-auto p-1 py-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setActiveCategoryFilter("all");
                                                            setShowHistoryCategoryDropdown(false);
                                                            setHistoryCategorySearch("");
                                                        }}
                                                        className="w-full px-3 py-2 text-xs text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                    >
                                                        <span className={activeCategoryFilter === "all" ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                            Semua Kategori
                                                        </span>
                                                        {activeCategoryFilter === "all" && <Check className="w-3 h-3 text-indigo-600" />}
                                                    </button>
                                                    {CATEGORY_OPTIONS.filter(opt =>
                                                        opt.name.toLowerCase().includes(historyCategorySearch.toLowerCase())
                                                    ).map((opt) => (
                                                        <button
                                                            key={opt.name}
                                                            type="button"
                                                            onClick={() => {
                                                                setActiveCategoryFilter(opt.name);
                                                                setShowHistoryCategoryDropdown(false);
                                                                setHistoryCategorySearch("");
                                                            }}
                                                            className="w-full px-3 py-2 text-xs text-left hover:bg-indigo-50 rounded-lg flex justify-between items-center transition-colors group"
                                                        >
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-sm">{opt.icon}</span>
                                                                <span className={activeCategoryFilter === opt.name ? "font-semibold text-indigo-600" : "text-gray-700"}>
                                                                    {opt.name}
                                                                </span>
                                                            </div>
                                                            {activeCategoryFilter === opt.name && <Check className="w-3 h-3 text-indigo-600" />}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Overlay for Category Click Outside */}
                                    {showHistoryCategoryDropdown && (
                                        <div
                                            className="fixed inset-0 z-10"
                                            onClick={() => {
                                                setShowHistoryCategoryDropdown(false);
                                                setHistoryCategorySearch("");
                                            }}
                                        />
                                    )}

                                    <button
                                        onClick={() => setActiveFilter("all")}
                                        className={`px-3 py-2 rounded-full text-xs font-medium border transition-colors h-[34px] flex items-center shrink-0 whitespace-nowrap ${activeFilter === "all" ? "bg-gray-900 text-white border-gray-900" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                            }`}
                                    >
                                        Semua
                                    </button>
                                    <button
                                        onClick={() => setActiveFilter("income")}
                                        className={`px-3 py-2 rounded-full text-xs font-medium border transition-colors h-[34px] flex items-center shrink-0 whitespace-nowrap ${activeFilter === "income" ? "bg-emerald-100 text-emerald-700 border-emerald-200" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                            }`}
                                    >
                                        Pemasukan
                                    </button>
                                    <button
                                        onClick={() => setActiveFilter("expense")}
                                        className={`px-3 py-2 rounded-full text-xs font-medium border transition-colors h-[34px] flex items-center shrink-0 whitespace-nowrap ${activeFilter === "expense" ? "bg-rose-100 text-rose-700 border-rose-200" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                            }`}
                                    >
                                        Pengeluaran
                                    </button>
                                </div>
                            </div>

                            <div className={isApp ? "space-y-2" : "space-y-4"}>
                                {visibleTransactions.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center py-12 text-center">
                                        <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mb-4">
                                            <Wallet className="w-8 h-8 text-gray-300" />
                                        </div>
                                        <p className="text-gray-500">Belum ada transaksi di bulan ini</p>
                                    </div>
                                ) : (
                                    visibleTransactions.map((transaction) => (
                                        <div
                                            key={transaction.id}
                                            className={`group flex flex-col sm:flex-row items-start sm:items-center justify-between rounded-xl border border-gray-100 hover:bg-gray-50 hover:border-gray-100 transition-all duration-200 ${isApp ? "p-3 gap-3" : "p-4 border-transparent gap-4"}`}
                                        >
                                            <div className={`flex items-center flex-1 min-w-0 ${isApp ? "gap-2.5" : "gap-4"}`}>
                                                <div className={`rounded-full flex items-center justify-center shrink-0 ${isApp ? "w-10 h-10" : "w-12 h-12"} ${transaction.type === "income" ? "bg-emerald-100/50 text-emerald-600" : "bg-rose-100/50 text-rose-600"
                                                    }`}>
                                                    {transaction.type === "income" ? (
                                                        <TrendingUp className={isApp ? "w-5 h-5" : "w-6 h-6"} />
                                                    ) : (
                                                        <TrendingDown className={isApp ? "w-5 h-5" : "w-6 h-6"} />
                                                    )}
                                                </div>
                                                <div className="min-w-0">
                                                    <p className="font-semibold text-gray-900 group-hover:text-indigo-600 transition-colors">
                                                        {transaction.description}
                                                    </p>
                                                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500 mt-1">
                                                        <Calendar className="w-3 h-3" />
                                                        {transaction.date ? new Date(transaction.date).toLocaleDateString("id-ID", {
                                                            day: "numeric", month: "long", year: "numeric"
                                                        }) : "Tanpa Tanggal"}

                                                        {transaction.account && (
                                                            <span className={`ml-2 px-2 py-0.5 rounded-full text-[10px] border border-transparent font-medium ${getAccountColor(transaction.account)}`}>
                                                                {transaction.account}
                                                            </span>
                                                        )}

                                                        {transaction.category && (
                                                            <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] border border-gray-200 bg-gray-50 text-gray-600 font-medium flex items-center gap-1">
                                                                <span>{CATEGORY_OPTIONS.find(c => c.name === transaction.category)?.icon || "🏷️"}</span>
                                                                {transaction.category}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center justify-between w-full sm:w-auto gap-6">
                                                <p className={`font-bold whitespace-nowrap ${transaction.type === "income" ? "text-emerald-600" : "text-gray-900"
                                                    }`}>
                                                    {transaction.type === "income" ? "+" : "-"} Rp {formatRupiah(transaction.amount)}
                                                </p>

                                                {/* Action Buttons */}
                                                <div className="flex gap-1.5 shrink-0">
                                                    <button
                                                        onClick={() => handleEdit(transaction)}
                                                className="p-2.5 text-indigo-500 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-colors"
                                                        title="Edit"
                                                aria-label={`Edit ${transaction.description}`}
                                                    >
                                                        <Pencil className="w-4 h-4" />
                                                    </button>
                                                    <button
                                                        onClick={() => deleteTransaction(transaction.id)}
                                                className="p-2.5 text-rose-500 bg-rose-50 hover:bg-rose-100 rounded-lg transition-colors"
                                                        title="Hapus"
                                                aria-label={`Hapus ${transaction.description}`}
                                                    >
                                                        <Trash2 className="w-4 h-4" />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Bottom Navigation (mobile-app style) */}
            {isApp && <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-gray-200 pb-[env(safe-area-inset-bottom)]">
                <div className="max-w-md mx-auto grid grid-cols-5 items-end h-16 px-2">
                    {([
                        { id: "home", label: "Beranda", Icon: Home },
                        { id: "history", label: "Riwayat", Icon: History },
                    ] as const).map(({ id, label, Icon }) => (
                        <button key={id} onClick={() => changeTab(id)} className={`flex flex-col items-center justify-center gap-0.5 h-full text-[11px] font-medium ${tab === id ? "text-indigo-600" : "text-gray-400"}`}>
                            <Icon className="w-6 h-6" />
                            {label}
                        </button>
                    ))}
                    <div className="flex justify-center">
                        <button onClick={() => changeTab("add")} aria-label="Tambah Transaksi" className={`-mt-6 w-14 h-14 rounded-full flex items-center justify-center text-white shadow-lg shadow-indigo-300 active:scale-95 transition-transform ${tab === "add" ? "bg-violet-700" : "bg-gradient-to-br from-indigo-600 to-violet-600"}`}>
                            <Plus className="w-7 h-7" />
                        </button>
                    </div>
                    <button onClick={() => changeTab("invest")} className={`flex flex-col items-center justify-center gap-0.5 h-full text-[11px] font-medium ${tab === "invest" ? "text-indigo-600" : "text-gray-400"}`}>
                        <TrendingUp className="w-6 h-6" />
                        Investasi
                    </button>
                    <button onClick={() => changeTab("profile")} className={`flex flex-col items-center justify-center gap-0.5 h-full text-[11px] font-medium ${tab === "profile" ? "text-indigo-600" : "text-gray-400"}`}>
                        <User className="w-6 h-6" />
                        Profil
                    </button>
                </div>
            </nav>}
            {/* 📅 Month Picker Dropdown — rendered at root to escape navbar stacking context */}
            {showMonthPicker && (
                <div
                    ref={monthPickerRef}
                    style={{
                        position: "fixed",
                        top: pickerPos.top,
                        right: pickerPos.right,
                        zIndex: 9999,
                    }}
                    className="w-64 bg-white rounded-2xl shadow-2xl border border-gray-100 animate-in fade-in zoom-in-95 duration-150"
                >
                    {/* Year Navigator */}
                    <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 bg-gray-50 rounded-t-2xl">
                        <button
                            onClick={() => setPickerYear(pickerYear - 1)}
                            className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-200 text-gray-500 transition-colors"
                        >
                            <ChevronDown className="w-4 h-4 rotate-90" />
                        </button>
                        <span className="text-sm font-bold text-gray-800">{pickerYear}</span>
                        <button
                            onClick={() => setPickerYear(pickerYear + 1)}
                            className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-200 text-gray-500 transition-colors"
                        >
                            <ChevronDown className="w-4 h-4 -rotate-90" />
                        </button>
                    </div>
                    {/* Month Grid */}
                    <div className="grid grid-cols-3 gap-1.5 p-3">
                        {MONTHS_ID.map((m, i) => {
                            const val = `${pickerYear}-${String(i + 1).padStart(2, "0")}`;
                            const isActive = val === selectedMonth;
                            const isCurrentMonth = val === new Date().toISOString().slice(0, 7);
                            return (
                                <button
                                    key={m}
                                    onClick={() => selectMonth(i)}
                                    className={`py-2 rounded-xl text-xs font-semibold transition-all ${
                                        isActive
                                            ? "bg-indigo-600 text-white shadow-md shadow-indigo-200"
                                            : isCurrentMonth
                                            ? "bg-indigo-50 text-indigo-600 border border-indigo-200"
                                            : "hover:bg-gray-100 text-gray-600"
                                    }`}
                                >
                                    {m}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* 📷 Scan Invoice Modal */}
            {showScanModal && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
                    <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden animate-in slide-in-from-bottom duration-300">

                        {/* Modal Header */}
                        <div className="flex items-center justify-between px-6 pt-6 pb-4 border-b border-gray-100">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 bg-indigo-100 rounded-2xl flex items-center justify-center">
                                    <ScanLine className="w-5 h-5 text-indigo-600" />
                                </div>
                                <div>
                                    <h4 className="font-bold text-gray-900 text-base">Scan Struk / Invoice</h4>
                                    <p className="text-xs text-gray-400">AI akan membaca data otomatis</p>
                                </div>
                            </div>
                            <button
                                onClick={closeScanModal}
                                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors"
                            >
                                <X className="w-4 h-4 text-gray-500" />
                            </button>
                        </div>

                        <div className="p-6 space-y-4">

                            {/* Preview Area */}
                            {scanPreview ? (
                                <div className="relative rounded-2xl overflow-hidden border border-gray-100 bg-gray-50">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={scanPreview}
                                        alt="Preview struk"
                                        className="w-full max-h-56 object-contain"
                                    />
                                    {scanLoading && (
                                        <div className="absolute inset-0 bg-white/80 backdrop-blur-sm flex flex-col items-center justify-center gap-3">
                                            <div className="relative">
                                                <div className="w-12 h-12 border-4 border-indigo-100 border-t-indigo-600 rounded-full animate-spin" />
                                                <Sparkles className="w-4 h-4 text-indigo-600 absolute inset-0 m-auto" />
                                            </div>
                                            <p className="text-sm font-medium text-indigo-700">Sedang menganalisis struk...</p>
                                            <p className="text-xs text-gray-400">AI sedang membaca data transaksi</p>
                                        </div>
                                    )}
                                    {scanSuccess && (
                                        <div className="absolute inset-0 bg-emerald-500/90 backdrop-blur-sm flex flex-col items-center justify-center gap-2">
                                            <div className="w-14 h-14 bg-white rounded-full flex items-center justify-center shadow-lg">
                                                <Check className="w-7 h-7 text-emerald-500" />
                                            </div>
                                            <p className="text-white font-bold text-base">Struk berhasil dibaca!</p>
                                            {scanConfidence > 0 && (
                                                <p className="text-emerald-100 text-xs">Akurasi: {Math.round(scanConfidence * 100)}%</p>
                                            )}
                                        </div>
                                    )}
                                </div>
                            ) : (
                                /* Upload Options */
                                <div className="grid grid-cols-2 gap-3">
                                    {/* Camera Option */}
                                    <label className="group flex flex-col items-center justify-center gap-3 p-5 rounded-2xl border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/50 hover:bg-indigo-50 cursor-pointer transition-all">
                                        <input
                                            type="file"
                                            accept="image/*"
                                            capture="environment"
                                            className="hidden"
                                            onChange={(e) => {
                                                const file = e.target.files?.[0];
                                                if (file) handleScanImage(file);
                                            }}
                                        />
                                        <div className="w-12 h-12 bg-indigo-100 group-hover:bg-indigo-200 rounded-2xl flex items-center justify-center transition-colors">
                                            <Camera className="w-6 h-6 text-indigo-600" />
                                        </div>
                                        <div className="text-center">
                                            <p className="text-sm font-semibold text-gray-800">Buka Kamera</p>
                                            <p className="text-xs text-gray-400 mt-0.5">Foto struk langsung</p>
                                        </div>
                                    </label>

                                    {/* Gallery Option */}
                                    <label className="group flex flex-col items-center justify-center gap-3 p-5 rounded-2xl border-2 border-dashed border-violet-200 hover:border-violet-400 bg-violet-50/50 hover:bg-violet-50 cursor-pointer transition-all">
                                        <input
                                            type="file"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={(e) => {
                                                const file = e.target.files?.[0];
                                                if (file) handleScanImage(file);
                                            }}
                                        />
                                        <div className="w-12 h-12 bg-violet-100 group-hover:bg-violet-200 rounded-2xl flex items-center justify-center transition-colors">
                                            <ImageIcon className="w-6 h-6 text-violet-600" />
                                        </div>
                                        <div className="text-center">
                                            <p className="text-sm font-semibold text-gray-800">Dari Galeri</p>
                                            <p className="text-xs text-gray-400 mt-0.5">Screenshot / foto</p>
                                        </div>
                                    </label>
                                </div>
                            )}

                            {/* Error State */}
                            {scanError && (
                                <div className="flex items-start gap-3 p-4 bg-rose-50 rounded-2xl border border-rose-100">
                                    <AlertCircle className="w-4 h-4 text-rose-500 mt-0.5 shrink-0" />
                                    <div>
                                        <p className="text-sm font-medium text-rose-700">{scanError}</p>
                                        <button
                                            onClick={() => { setScanError(null); setScanPreview(null); }}
                                            className="text-xs text-rose-500 hover:text-rose-700 mt-1 underline"
                                        >
                                            Coba lagi
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Tips */}
                            {!scanPreview && (
                                <div className="bg-amber-50 rounded-2xl p-4 border border-amber-100">
                                    <p className="text-xs font-semibold text-amber-700 mb-1.5">💡 Tips agar hasil lebih akurat:</p>
                                    <ul className="space-y-1">
                                        <li className="text-xs text-amber-600">• Pastikan struk terlihat jelas & tidak blur</li>
                                        <li className="text-xs text-amber-600">• Foto dengan pencahayaan yang cukup</li>
                                        <li className="text-xs text-amber-600">• Bisa dari struk fisik, nota digital, atau screenshot</li>
                                    </ul>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Telegram Bot Connect Modal */}
            {showTelegramModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 animate-in fade-in">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-6 border border-gray-100 relative">
                        <div className="flex items-center justify-between pb-4 border-b border-gray-100">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-2xl bg-sky-100 flex items-center justify-center text-sky-600 shadow-inner">
                                    <Send className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-gray-900 text-base">Sambungkan Bot Telegram</h3>
                                    <p className="text-xs text-gray-500">Catat keuangan otomatis langsung via chat</p>
                                </div>
                            </div>
                            <button
                                onClick={() => setShowTelegramModal(false)}
                                className="p-1.5 rounded-xl text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="mt-5 space-y-4">
                            <div>
                                <label className="text-[11px] font-bold uppercase tracking-wider text-gray-400 block mb-1.5">
                                    CLERK USER ID ANDA
                                </label>
                                <div className="flex items-center gap-2 bg-gray-50 p-2.5 rounded-2xl border border-gray-200">
                                    <code className="text-xs font-mono text-gray-800 truncate flex-1 font-semibold pl-1">
                                        {user?.id || "Memuat ID..."}
                                    </code>
                                    <button
                                        onClick={() => {
                                            if (user?.id) {
                                                navigator.clipboard.writeText(user.id);
                                                setCopiedId(true);
                                                setTimeout(() => setCopiedId(false), 2000);
                                            }
                                        }}
                                        className="px-3 py-1.5 text-xs font-semibold bg-white hover:bg-gray-100 border border-gray-200 rounded-xl text-gray-700 shadow-sm flex items-center gap-1.5 transition-all active:scale-95 shrink-0"
                                    >
                                        {copiedId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                                        <span className={copiedId ? "text-emerald-600" : ""}>{copiedId ? "Tersalin!" : "Salin ID"}</span>
                                    </button>
                                </div>
                            </div>

                            <div className="bg-sky-50/80 p-4 rounded-2xl border border-sky-100 text-xs text-sky-950 space-y-2.5">
                                <p className="font-bold text-sky-900 flex items-center gap-1.5">
                                    <span>🤖</span> Cara Menghubungkan ke Bot:
                                </p>
                                <ol className="list-decimal list-inside space-y-1.5 text-sky-800 leading-relaxed">
                                    <li>Klik tombol <b>Buka Bot di Telegram</b> di bawah ini.</li>
                                    <li>Atau salin ID Anda di atas, buka <a href="https://t.me/tracker_budgetly_bot" target="_blank" rel="noopener noreferrer" className="underline font-bold text-sky-900">@tracker_budgetly_bot</a>, lalu kirimkan ID Anda ke bot.</li>
                                </ol>
                                <p className="text-[11px] text-sky-600 pt-1 border-t border-sky-100">
                                    ✨ <i>Cukup hubungkan 1 kali. Akun tersimpan otomatis tanpa perlu login lagi!</i>
                                </p>
                            </div>
                        </div>

                        <div className="mt-6 flex flex-col sm:flex-row gap-2">
                            <a
                                href={user?.id ? `https://t.me/tracker_budgetly_bot?start=${user.id}` : "https://t.me/tracker_budgetly_bot"}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex-1 py-2.5 bg-sky-500 hover:bg-sky-600 text-white rounded-xl text-sm font-semibold transition-all shadow-sm flex items-center justify-center gap-2 text-center"
                            >
                                <Send className="w-4 h-4" />
                                <span>Buka Bot di Telegram</span>
                            </a>
                            <button
                                onClick={() => setShowTelegramModal(false)}
                                className="py-2.5 px-5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-sm font-semibold transition-all"
                            >
                                Tutup
                            </button>
                        </div>
                    </div>
                </div>
            )}
            <AccountSettingsModal
                open={showAccountSettingsModal}
                onClose={() => setShowAccountSettingsModal(false)}
                accounts={allAccounts}
                accountBalances={accountBalances}
                settings={accountSettings}
                onSettingsChange={setAccountSettings}
                onTransactionsUpdated={refreshTransactions}
            />
            <WhatsAppSettingsModal
                open={showWhatsappModal}
                onClose={() => setShowWhatsappModal(false)}
            />
        </main>
    );
}
