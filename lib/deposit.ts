export interface DepositTenorOption {
    value: string;
    label: string;
    shortLabel: string;
    days?: number;
    months?: number;
}

export const DEPOSIT_TENORS: DepositTenorOption[] = [
    { value: "14d", label: "14 Hari", shortLabel: "14 Hr", days: 14 },
    { value: "1m", label: "1 Bulan", shortLabel: "1 Bln", months: 1 },
    { value: "3m", label: "3 Bulan", shortLabel: "3 Bln", months: 3 },
    { value: "6m", label: "6 Bulan", shortLabel: "6 Bln", months: 6 },
    { value: "12m", label: "12 Bulan", shortLabel: "12 Bln", months: 12 },
];

export const DIGITAL_BANKS = [
    "Jago",
    "Bank Saqu",
    "Krom Bank",
    "SeaBank",
    "Superbank",
    "blu by BCA",
    "Neo Bank",
    "Allo Bank",
    "BCA",
    "Mandiri",
    "BRI",
    "BNI",
    "Permata",
    "Lainnya",
];

export const INVESTMENT_PLATFORMS = [
    "Jago",
    "Bank Saqu",
    "Krom Bank",
    "SeaBank",
    "Superbank",
    "blu by BCA",
    "Neo Bank",
    "Allo Bank",
    "Bibit",
    "Stockbit",
    "Ajaib",
    "Pluang",
    "Bareksa",
    "Indodax",
    "Emas",
    "Deposito",
    "Visa Jago",
    "BCA",
    "Mandiri",
    "BRI",
    "BNI",
    "Permata",
    "Lainnya",
];

export const INVESTMENT_TYPES = [
    "Deposito",
    "Reksa Dana",
    "Saham",
    "Emas",
    "Crypto",
    "Obligasi",
    "Lainnya",
];

const WIB_OFFSET_MS = 7 * 3600_000;

export function getTenorOption(tenor?: string | null): DepositTenorOption | undefined {
    if (!tenor) return undefined;
    return DEPOSIT_TENORS.find((t) => t.value === tenor);
}

export function getTenorLabel(tenor?: string | null): string {
    return getTenorOption(tenor)?.label || tenor || "-";
}

export function formatDepositDescription(
    kind: "Deposito" | "Pencairan Deposito" | "Bunga Deposito",
    name: string,
    platform: string,
    includeName: boolean
): string {
    return `${kind}${includeName ? ` ${name}` : ""} (${platform})`;
}

/**
 * Normalisasi string/Date menjadi tanggal UTC murni (YYYY-MM-DDT00:00:00.000Z)
 * agar perhitungan jatuh tempo bebas pergeseran timezone.
 */
export function normalizeDateUtc(input: string | Date): Date | null {
    if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) return null;
        return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
    }
    const trimmed = input.trim();
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        const y = Number(match[1]);
        const m = Number(match[2]) - 1;
        const d = Number(match[3]);
        const dt = new Date(Date.UTC(y, m, d));
        return Number.isNaN(dt.getTime()) ? null : dt;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

/**
 * Hitung tanggal jatuh tempo dari tanggal mulai & tenor (14d, 1m, 3m, 6m, 12m).
 * Penambahan bulan menjaga tanggal akhir bulan (mis. 31 Jan + 1 bln -> 28/29 Feb).
 */
export function calculateMaturityDate(
    startDateInput?: string | Date | null,
    tenor?: string | null
): Date | null {
    if (!startDateInput || !tenor) return null;
    const start = normalizeDateUtc(startDateInput);
    const opt = getTenorOption(tenor);
    if (!start || !opt) return null;

    if (opt.days) {
        return new Date(start.getTime() + opt.days * 86400_000);
    }
    if (opt.months) {
        const year = start.getUTCFullYear();
        const month = start.getUTCMonth();
        const day = start.getUTCDate();
        const targetMonthTotal = month + opt.months;
        const targetYear = year + Math.floor(targetMonthTotal / 12);
        const targetMonth = targetMonthTotal % 12;
        const lastDayOfTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
        return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDayOfTarget)));
    }
    return null;
}

/**
 * Tanggal hari ini dalam WIB sebagai UTC midnight.
 */
export function getTodayWibUtc(): Date {
    const nowWib = new Date(Date.now() + WIB_OFFSET_MS);
    return new Date(Date.UTC(nowWib.getUTCFullYear(), nowWib.getUTCMonth(), nowWib.getUTCDate()));
}

/**
 * Selisih hari dari hari ini (WIB) sampai tanggal cair.
 * 0 = cair hari ini, 1 = besok, negatif = sudah lewat.
 */
export function getDaysUntilMaturity(maturityDate?: string | Date | null): number | null {
    if (!maturityDate) return null;
    const target = normalizeDateUtc(maturityDate);
    if (!target) return null;
    const today = getTodayWibUtc();
    return Math.round((target.getTime() - today.getTime()) / 86400_000);
}

export function formatDateInput(dateInput?: string | Date | null): string {
    if (!dateInput) return "";
    const d = normalizeDateUtc(dateInput);
    if (!d) return "";
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

export function formatDateIndoShort(dateInput?: string | Date | null): string {
    if (!dateInput) return "-";
    const d = normalizeDateUtc(dateInput);
    if (!d) return "-";
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function normalizeTenorFromText(input?: string | null): string | null {
    if (!input) return null;
    const s = input.toLowerCase().replace(/\s+/g, "");
    if (["14d", "14hari", "14hr", "2minggu"].includes(s)) return "14d";
    if (["1m", "1bln", "1bulan", "30hari", "30d"].includes(s)) return "1m";
    if (["3m", "3bln", "3bulan", "90hari", "90d"].includes(s)) return "3m";
    if (["6m", "6bln", "6bulan", "180hari", "180d"].includes(s)) return "6m";
    if (["12m", "12bln", "12bulan", "1thn", "1tahun", "365hari"].includes(s)) return "12m";
    return DEPOSIT_TENORS.some((t) => t.value === s) ? s : null;
}

export interface DepositInterestBreakdown {
    durationDays: number;
    grossInterest: number;
    taxAmount: number;
    netInterest: number;
    totalMaturityAmount: number;
    taxRate: number;
}

export function getTenorApproxDays(tenor?: string | null): number {
    switch (tenor) {
        case "14d": return 14;
        case "1m": return 30;
        case "3m": return 90;
        case "6m": return 180;
        case "12m": return 365;
        default: return 30;
    }
}

/**
 * Hitung bunga deposito (basis 365 hari/tahun, mengikuti praktik bank digital Indonesia).
 * Jika startDate & maturityDate tersedia, pakai selisih hari aktual.
 */
export function calculateDepositInterest(params: {
    amount: number;
    interestRate?: number | null;
    startDate?: string | Date | null;
    maturityDate?: string | Date | null;
    tenor?: string | null;
    taxRate?: number | null;
}): DepositInterestBreakdown | null {
    const amount = Number(params.amount) || 0;
    const rate = Number(params.interestRate) || 0;
    if (amount <= 0 || rate <= 0) return null;

    let durationDays = getTenorApproxDays(params.tenor);
    if (params.startDate && params.maturityDate) {
        const s = normalizeDateUtc(params.startDate);
        const m = normalizeDateUtc(params.maturityDate);
        if (s && m && m.getTime() > s.getTime()) {
            durationDays = Math.round((m.getTime() - s.getTime()) / 86400_000);
        }
    }

    const taxRate = params.taxRate === undefined || params.taxRate === null
        ? 20
        : Math.max(0, Math.min(100, Number(params.taxRate) || 0));

    const grossInterestExact = amount * (rate / 100) * (durationDays / 365);
    const taxAmountExact = grossInterestExact * (taxRate / 100);
    const grossInterest = Math.round(grossInterestExact);
    const taxAmount = Math.round(taxAmountExact);
    const netInterest = Math.floor(grossInterestExact - taxAmountExact);

    return {
        durationDays,
        grossInterest,
        taxAmount,
        netInterest,
        totalMaturityAmount: amount + netInterest,
        taxRate,
    };
}

/**
 * Mengenali transaksi internal potong pokok / pencairan pokok deposito.
 * Transaksi ini tetap memengaruhi saldo per akun, tetapi disembunyikan dari
 * Riwayat Transaksi dan perhitungan Pemasukan/Pengeluaran bulanan.
 * Catatan: transaksi bunga deposito (kategori "Bunga") TIDAK disembunyikan.
 */
export function isDepositPrincipalTransaction(
    tx: { id: number; description: string; category?: string | null },
    hiddenIds?: Set<number>
): boolean {
    if (hiddenIds && hiddenIds.has(tx.id)) return true;
    return (
        tx.category === "Investasi & Saham" &&
        (tx.description.startsWith("Deposito ") || tx.description.startsWith("Pencairan Deposito "))
    );
}

