import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { generateGeminiContent } from "@/lib/gemini";
import {
    calculateDepositInterest,
    calculateMaturityDate,
    formatDateIndoShort,
    getDaysUntilMaturity,
    getTenorLabel,
    isDepositPrincipalTransaction,
    normalizeDateUtc,
    normalizeTenorFromText,
} from "@/lib/deposit";
import { computeCappedDeduction, settleMaturedDeposits } from "@/lib/deposit-settlement";
import { applyAccountRules } from "@/lib/account-rules";

export const maxDuration = 60; // Izinkan durasi hingga 60s untuk pemrosesan AI di serverless

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_TELEGRAM_ID = process.env.TELEGRAM_ALLOWED_USER_ID;
const CLERK_USER_ID = process.env.TELEGRAM_DEFAULT_CLERK_USER_ID;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const ACCOUNT_OPTIONS = [
    "BCA", "blu by BCA", "BRI", "BNI", "Mandiri", "BJB", "Permata",
    "SeaBank", "Jago", "Flip", "GoPay", "ShopeePay", "OVO", "DANA",
    "Bibit", "Stockbit", "Ajaib", "Superbank", "Bank Saqu", "Krom Bank",
    "Dana Darurat", "Uang Tunai", "Lainnya"
];

const CATEGORY_OPTIONS = [
    "Makanan & Minuman", "Belanja & Pakaian", "Kesehatan & Skincare",
    "Investasi & Saham", "Top Up & Tabungan", "Komunikasi & Internet",
    "Ibadah & Sosial", "Tempat Tinggal", "Hobby & Gaming", "Elektronik",
    "Transportasi", "Biaya Admin & Pajak", "Pendidikan", "Tagihan",
    "Penghasilan", "Bunga", "Lainnya"
];

const BOT_COMMANDS = [
    { command: "menu", description: "Buka menu & tombol pintasan" },
    { command: "revisi", description: "Revisi / batalkan transaksi terakhir" },
    { command: "saldo", description: "Cek saldo rekening & e-wallet" },
    { command: "deposito", description: "Cek daftar deposito & tanggal cair" },
    { command: "investasi", description: "Cek portofolio investasi & saham" },
    { command: "rekap", description: "Rekap pengeluaran bulan ini" },
    { command: "riwayat", description: "Lihat 10 transaksi terakhir" },
    { command: "bantuan", description: "Panduan cara penggunaan bot" },
    { command: "status", description: "Cek status akun Budgetly" },
    { command: "logout", description: "Putuskan koneksi akun Budgetly" }
];

const MAIN_MENU_KEYBOARD = {
    inline_keyboard: [
        [
            { text: "🏦 Cek Deposito", callback_data: "cmd_deposito" },
            { text: "📈 Portofolio Investasi", callback_data: "cmd_investasi" }
        ],
        [
            { text: "💳 Cek Saldo", callback_data: "cmd_saldo" },
            { text: "📊 Rekap Bulan Ini", callback_data: "cmd_rekap" }
        ],
        [
            { text: "📜 10 Riwayat", callback_data: "cmd_riwayat" },
            { text: "✏️ Revisi Terakhir", callback_data: "cmd_revisi" }
        ],
        [
            { text: "❓ Panduan & Bantuan", callback_data: "cmd_bantuan" },
            { text: "👤 Status Akun", callback_data: "cmd_status" }
        ]
    ]
};

const QUICK_REVISI_KEYBOARD = {
    inline_keyboard: [
        [
            { text: "✏️ Revisi Transaksi Ini", callback_data: "cmd_revisi" },
            { text: "💳 Cek Saldo", callback_data: "cmd_saldo" }
        ]
    ]
};

const INVESTMENT_PLATFORMS = [
    "Jago", "Bank Saqu", "Krom Bank", "SeaBank", "Superbank", "blu by BCA", "Neo Bank", "Allo Bank",
    "Bibit", "Stockbit", "Ajaib", "Pluang", "Bareksa", "Indodax",
    "TokoCrypto", "Emas", "Deposito", "Visa Jago", "BCA", "Mandiri", "BRI", "BNI", "Permata", "Lainnya"
];

const INVESTMENT_TYPES = [
    "Reksa Dana", "Saham", "Emas", "Crypto", "Obligasi", "Deposito", "Lainnya"
];

interface GeminiReceiptResult {
    error?: string;
    isTransfer?: boolean;
    type?: "expense" | "income";
    amount?: number;
    description?: string;
    account?: string;
    toAccount?: string;
    category?: string;
    date?: string;
}

interface GeminiTextResult {
    action?: "transfer" | "single" | "chat" | "history" | "revision" | "investment";
    amount?: number;
    adminFee?: number;
    fromAccount?: string;
    toAccount?: string;
    type?: "expense" | "income";
    account?: string;
    category?: string;
    description?: string;
    date?: string;
    reply?: string;
    instruction?: string;
    investmentName?: string;
    investmentPlatform?: string;
    investmentType?: string;
    investmentUnits?: number;
    fundingAccount?: string;
    note?: string;
    startDate?: string;
    tenor?: string;
    interestRate?: number;
    taxRate?: number;
    deductFromAccount?: boolean;
}

function formatRupiah(amount: number): string {
    return new Intl.NumberFormat("id-ID", {
        style: "currency",
        currency: "IDR",
        maximumFractionDigits: 0
    }).format(amount);
}

function formatTanggalIndo(d: Date): string {
    const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
    const months = [
        "Januari", "Februari", "Maret", "April", "Mei", "Juni",
        "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

async function sendTelegramMessage(
    chatId: number | string,
    text: string,
    replyToMessageId?: number,
    replyMarkup?: object
) {
    if (!BOT_TOKEN) return;
    try {
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                parse_mode: "HTML",
                reply_to_message_id: replyToMessageId,
                ...(replyMarkup ? { reply_markup: replyMarkup } : {})
            }),
        });
    } catch (err) {
        console.error("[Telegram] Error sending message:", err);
    }
}

async function answerCallbackQuery(callbackQueryId: string, text?: string) {
    if (!BOT_TOKEN) return;
    try {
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                callback_query_id: callbackQueryId,
                ...(text ? { text } : {})
            }),
        });
    } catch (err) {
        console.error("[Telegram] Error answering callback query:", err);
    }
}

async function sendChatAction(chatId: number | string, action: string = "typing") {
    if (!BOT_TOKEN) return;
    try {
        fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendChatAction`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                chat_id: chatId,
                action,
            }),
        }).catch(() => {});
    } catch (err) {
        console.error("[Telegram] Error sending action:", err);
    }
}

async function claimTelegramUpdate(updateId: unknown): Promise<boolean> {
    if (updateId === undefined || updateId === null) return true;

    try {
        await db.telegramUpdate.create({
            data: { updateId: String(updateId) },
        });
        return true;
    } catch (error) {
        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002"
        ) {
            return false;
        }
        throw error;
    }
}

// Daftarkan commands bot ke Telegram agar saat user mengetik '/' muncul autocomplete pilihan menu
async function registerTelegramCommands(): Promise<boolean> {
    if (!BOT_TOKEN) return false;
    try {
        const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyCommands`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ commands: BOT_COMMANDS }),
        });

        // Set Menu Button di pojok bawah chat Telegram
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setChatMenuButton`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                menu_button: { type: "commands" }
            }),
        });

        const json = await res.json();
        return Boolean(json.ok);
    } catch (err) {
        console.error("[Telegram] Error registering commands:", err);
        return false;
    }
}

let hasRegisteredCommands = false;
async function ensureCommandsRegistered() {
    if (hasRegisteredCommands || !BOT_TOKEN) return;
    try {
        const ok = await registerTelegramCommands();
        if (ok) hasRegisteredCommands = true;
    } catch {
        // ignore
    }
}

// Auto-create tabel TelegramUser jika belum ada (failsafe)
let telegramUserTableReady = false;
async function ensureTelegramUserTable() {
    if (telegramUserTableReady) return;
    try {
        await db.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS "TelegramUser" (
                "id" SERIAL PRIMARY KEY,
                "telegramId" TEXT NOT NULL UNIQUE,
                "clerkUserId" TEXT NOT NULL,
                "telegramUsername" TEXT,
                "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);
        telegramUserTableReady = true;
    } catch {
        // Ignored if table already exists
    }
}

// Ambil Clerk User ID yang terhubung dengan akun Telegram ini
async function getLinkedClerkUserId(telegramId: string): Promise<string | null> {
    await ensureTelegramUserTable();
    try {
        const rows = await db.$queryRawUnsafe<Array<{ clerkUserId: string }>>(
            `SELECT "clerkUserId" FROM "TelegramUser" WHERE "telegramId" = $1 LIMIT 1`,
            telegramId
        );
        if (rows && rows.length > 0 && rows[0].clerkUserId) {
            return rows[0].clerkUserId;
        }
    } catch (e) {
        console.error("[Telegram] Error fetching TelegramUser:", e);
    }

    // Fallback khusus untuk akun owner yang diset via environment variable
    if (ALLOWED_TELEGRAM_ID && telegramId === ALLOWED_TELEGRAM_ID.trim() && CLERK_USER_ID) {
        return CLERK_USER_ID;
    }

    return null;
}

// Simpan / update hubungan Telegram ID ke Clerk User ID
async function linkTelegramUser(telegramId: string, clerkUserId: string, username?: string): Promise<boolean> {
    await ensureTelegramUserTable();
    try {
        await db.$executeRawUnsafe(
            `INSERT INTO "TelegramUser" ("telegramId", "clerkUserId", "telegramUsername", "updatedAt")
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
             ON CONFLICT ("telegramId")
             DO UPDATE SET "clerkUserId" = EXCLUDED."clerkUserId", "telegramUsername" = EXCLUDED."telegramUsername", "updatedAt" = CURRENT_TIMESTAMP`,
            telegramId,
            clerkUserId,
            username || null
        );
        return true;
    } catch (e) {
        console.error("[Telegram] Error linking TelegramUser:", e);
        return false;
    }
}

// Putuskan hubungan akun Telegram
async function unlinkTelegramUser(telegramId: string): Promise<boolean> {
    await ensureTelegramUserTable();
    try {
        await db.$executeRawUnsafe(
            `DELETE FROM "TelegramUser" WHERE "telegramId" = $1`,
            telegramId
        );
        return true;
    } catch {
        return false;
    }
}

// Tampilkan Menu Interaktif
async function handleShowMenu(chatId: number | string, clerkUserId: string, messageId?: number) {
    const menuMsg = `📋 <b>Menu Budgetly Assistant</b>\n\n` +
        `Silakan pilih menu di bawah ini atau ketik langsung perintah yang Anda inginkan:\n\n` +
        `• /saldo - Cek rincian saldo rekening & e-wallet\n` +
        `• /investasi - Cek portofolio investasi & saham\n` +
        `• /rekap - Ringkasan pengeluaran & pemasukan bulan ini\n` +
        `• /riwayat - 10 riwayat transaksi terakhir\n` +
        `• /revisi - Perbaiki atau batalkan transaksi terakhir\n` +
        `• /bantuan - Panduan lengkap & contoh pencatatan\n` +
        `• /status - Cek status koneksi akun Budgetly\n` +
        `• /logout - Putuskan koneksi akun`;

    await sendTelegramMessage(chatId, menuMsg, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Panduan / Bantuan
async function handleShowHelp(chatId: number | string, clerkUserId: string, messageId?: number) {
    const welcomeText = `👋 <b>Halo! Akun Budgetly Anda Sudah Terhubung!</b>
👤 ID: <code>${clerkUserId}</code>

💡 <b>Cara Penggunaan:</b>

1️⃣ <b>Transfer Antar Rekening & Admin Fee:</b>
• <i>"tf ke jago dari bri 300k ada admin 7500"</i>
• <i>"transfer 100k dari bca ke seabank"</i>
• <i>"top up ovo dari bca 25rb admin 1000"</i>
👉 <i>(Saldo pengirim terpotong nominal + admin, dan penerima bertambah!)</i>

2️⃣ <b>Catat Portofolio Investasi:</b>
• <i>"investasi bibit reksa dana 500rb"</i>
• <i>"beli saham bbca di stockbit 1.5jt pake bca"</i>
• <i>"beli emas antam 2 gram 2.6jt di pegadaian"</i>
• <i>"beli crypto btc 1jt di indodax pake jago"</i>
👉 <i>(Portofolio langsung tercatat di menu Investasi Budgetly!)</i>

3️⃣ <b>Pengeluaran / Pemasukan Teks:</b>
• <i>"makan siang geprek 25rb pake bca"</i>
• <i>"bensin 35k tunai"</i>
• <i>"gaji bulanan 10jt masuk mandiri"</i>

4️⃣ <b>Bisa Catat Tanggal Lampau (Kemarin, Lusa, dll):</b>
• <i>"kemarin saya makan bakso 25rb pake bca"</i>
• <i>"kemarin keluar 50rb buat bensin"</i>
• <i>"2 hari lalu tf ke gopay dari bca 100rb"</i>
👉 <i>(Tanggal otomatis disesuaikan ke kemarin / hari lampau!)</i>

5️⃣ <b>Kirim Foto Struk / QRIS / Bukti Transfer:</b>
• Langsung kirim foto screenshot QRIS atau bukti transfer!
• AI otomatis mendeteksi nominal, merchant, dan rekening pengeluaran.

✏️ <b>Revisi Transaksi (Jika Salah Ketik):</b>
• /revisi - Tampilkan transaksi terakhir & opsi ubah/hapus
• /revisi 35rb - Ubah nominal saja
• /revisi pake Mandiri - Ubah rekening saja
• /revisi makan soto 30rb pake jago - Ubah rincian lengkap
• /revisi hapus - Batalkan/hapus transaksi terakhir

📊 <b>Daftar Perintah (Ketik '/' untuk melihat menu):</b>
• /menu - Tampilkan tombol menu interaktif
• /saldo - Cek rincian saldo rekening & e-wallet
• /investasi - Cek portofolio investasi & saham
• /rekap - Ringkasan pengeluaran & pemasukan bulan ini
• /riwayat - Lihat 10 transaksi terakhir
• /revisi - Perbaiki atau batalkan transaksi terakhir
• /status - Cek status akun Anda
• /logout - Putuskan koneksi akun`;

    await sendTelegramMessage(chatId, welcomeText, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Portofolio Investasi
async function handleShowInvestments(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    await settleMaturedDeposits(clerkUserId);
    const investments = await db.investment.findMany({
        where: { userId: clerkUserId },
        orderBy: { createdAt: "desc" },
    });

    if (investments.length === 0) {
        const emptyMsg = `📈 <b>Portofolio Investasi Budgetly</b>\n\n` +
            `Belum ada portofolio investasi yang tercatat di akun Anda.\n\n` +
            `💡 <b>Cara Mencatat Investasi lewat Chat:</b>\n` +
            `• <i>"investasi bibit reksa dana 500rb"</i>\n` +
            `• <i>"beli saham bbca di stockbit 1.5jt pake bca"</i>\n` +
            `• <i>"beli emas antam 2 gram 2.6jt di pegadaian"</i>\n` +
            `• <i>"beli crypto btc 1jt di indodax pake jago"</i>\n\n` +
            `Portofolio otomatis tersimpan ke dashboard Budgetly Anda!`;
        await sendTelegramMessage(chatId, emptyMsg, messageId, MAIN_MENU_KEYBOARD);
        return;
    }

    const totalPortfolio = investments.reduce((sum, inv) => sum + (Number(inv.amount) || 0), 0);

    let msg = `📈 <b>Portofolio Investasi Anda (${investments.length} Aset):</b>\n\n`;
    for (const inv of investments) {
        msg += `• <b>${inv.name}</b> (${inv.platform})\n`;
        msg += `   🏷️ <i>${inv.type}</i>${inv.units ? ` • <b>${inv.units} unit</b>` : ""}${inv.tenor ? ` • ⏳ <b>${getTenorLabel(inv.tenor)}</b>` : ""}\n`;
        msg += `   💰 <b>Nilai:</b> <code>${formatRupiah(inv.amount)}</code>\n`;
        if (inv.type === "Deposito" && inv.maturityDate) {
            const days = getDaysUntilMaturity(inv.maturityDate);
            const statusText = days === null
                ? ""
                : days === 0
                    ? "🟢 Cair hari ini!"
                    : days === 1
                        ? "🟡 Cair besok!"
                        : days > 0
                            ? `${days} hari lagi`
                            : "Sudah cair";
            const interest = calculateDepositInterest({
                amount: inv.amount,
                interestRate: inv.interestRate,
                startDate: inv.startDate,
                maturityDate: inv.maturityDate,
                tenor: inv.tenor,
                taxRate: inv.taxRate,
            });
            if (interest) {
                msg += `   📈 <b>Bunga:</b> ${inv.interestRate}% p.a. • Bersih <code>+${formatRupiah(interest.netInterest)}</code> → Cair <code>${formatRupiah(interest.totalMaturityAmount)}</code>\n`;
            }
            msg += `   🎯 <b>Cair:</b> ${formatDateIndoShort(inv.maturityDate)}${statusText ? ` <i>(${statusText})</i>` : ""}\n`;
        }
        msg += `\n`;
    }
    msg += `━━━━━━━━━━━━━━━━━━━\n`;
    msg += `📊 <b>Total Nilai Portofolio:</b> <code>${formatRupiah(totalPortfolio)}</code>\n\n`;
    msg += `💡 <i>Ketik /deposito untuk melihat daftar deposito & jatuh tempo.</i>`;

    await sendTelegramMessage(chatId, msg, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Daftar Deposito Bank Digital & Jadwal Cair
async function handleShowDeposits(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    await settleMaturedDeposits(clerkUserId);
    const deposits = await db.investment.findMany({
        where: { userId: clerkUserId, type: "Deposito" },
        orderBy: [{ maturityDate: "asc" }, { createdAt: "desc" }],
    });

    if (deposits.length === 0) {
        const emptyMsg = `🏦 <b>Deposito Bank Digital</b>\n\n` +
            `Belum ada deposito yang tercatat.\n\n` +
            `💡 <b>Contoh Catat Deposito via Chat:</b>\n` +
            `• <i>"deposito jago 5jt tenor 3 bulan"</i>\n` +
            `• <i>"deposit bank saqu 2jt 1 bulan mulai kemarin"</i>\n` +
            `• <i>"deposito krom bank 10jt 6 bulan dari 2026-10-01"</i>\n` +
            `• <i>"deposito seabank 1jt 14 hari"</i>\n\n` +
            `Atau atur langsung di tab <b>Investasi</b> di aplikasi Budgetly!`;
        await sendTelegramMessage(chatId, emptyMsg, messageId, MAIN_MENU_KEYBOARD);
        return;
    }

    const totalDeposits = deposits.reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
    let totalNetInterest = 0;
    let msg = `🏦 <b>Daftar Deposito Anda (${deposits.length}):</b>\n\n`;
    for (const d of deposits) {
        const days = getDaysUntilMaturity(d.maturityDate);
        let badge = "⚪ Belum diatur tanggal";
        if (days !== null) {
            if (days < 0) badge = `✅ Sudah cair (${Math.abs(days)} hr lalu)`;
            else if (days === 0) badge = "🟢 <b>CAIR HARI INI!</b>";
            else if (days === 1) badge = "🟡 <b>Cair besok!</b>";
            else if (days <= 3) badge = `🟠 Cair ${days} hari lagi`;
            else badge = `⏳ Cair ${days} hari lagi`;
        }
        const interest = calculateDepositInterest({
            amount: d.amount,
            interestRate: d.interestRate,
            startDate: d.startDate,
            maturityDate: d.maturityDate,
            tenor: d.tenor,
            taxRate: d.taxRate,
        });
        if (interest) totalNetInterest += interest.netInterest;
        msg += `• <b>${d.name}</b> — <b>${d.platform}</b>\n`;
        msg += `   💰 Pokok: <code>${formatRupiah(d.amount)}</code>${d.tenor ? ` • ${getTenorLabel(d.tenor)}` : ""}${d.interestRate ? ` • ${d.interestRate}% p.a.` : ""}\n`;
        if (interest) {
            msg += `   📈 Bunga bersih: <code>+${formatRupiah(interest.netInterest)}</code> • Total cair: <code>${formatRupiah(interest.totalMaturityAmount)}</code>\n`;
        }
        if (d.startDate && d.maturityDate) {
            msg += `   📅 ${formatDateIndoShort(d.startDate)} → <b>${formatDateIndoShort(d.maturityDate)}</b>\n`;
        }
        msg += `   ${badge}\n\n`;
    }
    msg += `━━━━━━━━━━━━━━━━━━━\n`;
    msg += `💵 <b>Total Pokok Deposito:</b> <code>${formatRupiah(totalDeposits)}</code>\n`;
    if (totalNetInterest > 0) {
        msg += `✨ <b>Estimasi Total Bunga Bersih:</b> <code>+${formatRupiah(totalNetInterest)}</code>\n`;
        msg += `🎯 <b>Estimasi Total Cair:</b> <code>${formatRupiah(totalDeposits + totalNetInterest)}</code>\n`;
    }
    msg += `🔔 <i>Notifikasi otomatis dikirim H-3, H-1, dan hari-H pencairan.</i>`;

    await sendTelegramMessage(chatId, msg, messageId, MAIN_MENU_KEYBOARD);
}

async function getHiddenDepositTxIds(clerkUserId: string): Promise<Set<number>> {
    const ids = new Set<number>();
    const deposits = await db.investment.findMany({
        where: { userId: clerkUserId, type: "Deposito" },
        select: { transactionId: true, payoutTransactionId: true },
    });
    for (const d of deposits) {
        if (d.transactionId) ids.add(d.transactionId);
        if (d.payoutTransactionId) ids.add(d.payoutTransactionId);
    }
    return ids;
}

// Tampilkan Riwayat 10 Transaksi
async function handleShowHistory(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    const [hiddenDepositTxIds, allRecent] = await Promise.all([
        getHiddenDepositTxIds(clerkUserId),
        db.transaction.findMany({
            where: { userId: clerkUserId },
            orderBy: { date: "desc" },
            take: 50,
        }),
    ]);
    const transactions = allRecent
        .filter((t) => !isDepositPrincipalTransaction(t, hiddenDepositTxIds))
        .slice(0, 10);

    if (transactions.length === 0) {
        await sendTelegramMessage(
            chatId,
            "📜 <b>Riwayat Transaksi</b>\n\nBelum ada transaksi yang tercatat di akun Budgetly Anda.",
            messageId,
            MAIN_MENU_KEYBOARD
        );
        return;
    }

    let msg = `📜 <b>10 Riwayat Transaksi Terakhir:</b>\n\n`;
    for (const t of transactions) {
        const isIncome = t.type === "income";
        const symbol = isIncome ? "🟢" : "🔴";
        const sign = isIncome ? "+" : "-";
        const tDate = new Date(t.date);
        const dateStr = `${tDate.getDate().toString().padStart(2, "0")}/${(tDate.getMonth() + 1).toString().padStart(2, "0")}/${tDate.getFullYear()}`;

        msg += `${symbol} <b>${sign}${formatRupiah(t.amount)}</b> • ${t.description}\n`;
        msg += `   📅 <i>${dateStr}</i> | 🏦 <i>${t.account || "Lainnya"}</i> | 📁 <i>${t.category || "Lainnya"}</i>\n\n`;
    }

    msg += `💡 <i>Ketik /revisi jika ingin mengubah atau membatalkan transaksi terakhir.</i>`;

    await sendTelegramMessage(chatId, msg, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Rincian Saldo
async function handleShowSaldo(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    await Promise.all([
        settleMaturedDeposits(clerkUserId),
        applyAccountRules(clerkUserId),
    ]);
    const transactions = await db.transaction.findMany({
        where: { userId: clerkUserId },
    });

    const balances = transactions.reduce((acc, t) => {
        const accName = t.account || "Lainnya";
        const amt = Number(t.amount) || 0;
        if (!acc[accName]) acc[accName] = 0;
        if (t.type === "income") {
            acc[accName] += amt;
        } else {
            acc[accName] -= amt;
        }
        return acc;
    }, {} as Record<string, number>);

    const nonZeroAccounts = Object.entries(balances)
        .filter(([, bal]) => bal !== 0)
        .sort((a, b) => b[1] - a[1]);

    const totalBalance = Object.values(balances).reduce((sum, b) => sum + b, 0);

    if (nonZeroAccounts.length === 0) {
        await sendTelegramMessage(
            chatId,
            "🏦 <b>Saldo Akun Budgetly</b>\n\nBelum ada saldo transaksi yang tercatat di akun Anda.",
            messageId,
            MAIN_MENU_KEYBOARD
        );
        return;
    }

    let msg = `🏦 <b>Rincian Saldo Akun Budgetly:</b>\n\n`;
    for (const [accName, bal] of nonZeroAccounts) {
        msg += `• <b>${accName}</b>: <code>${formatRupiah(bal)}</code>\n`;
    }
    msg += `\n💰 <b>Total Saldo:</b> <code>${formatRupiah(totalBalance)}</code>`;

    await sendTelegramMessage(chatId, msg, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Rekap Bulan Ini
async function handleShowRekap(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    const now = new Date();
    const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [hiddenDepositTxIds, rawTransactions] = await Promise.all([
        getHiddenDepositTxIds(clerkUserId),
        db.transaction.findMany({
            where: {
                userId: clerkUserId,
                date: { gte: firstDayOfMonth },
            },
        }),
    ]);
    const transactions = rawTransactions.filter((t) => !isDepositPrincipalTransaction(t, hiddenDepositTxIds));

    let incomeTotal = 0;
    let expenseTotal = 0;

    for (const t of transactions) {
        if (t.type === "income") incomeTotal += Number(t.amount) || 0;
        else expenseTotal += Number(t.amount) || 0;
    }

    const monthNames = [
        "Januari", "Februari", "Maret", "April", "Mei", "Juni",
        "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    const currentMonthName = monthNames[now.getMonth()];

    const rekapMsg = `📊 <b>Rekap Bulan ${currentMonthName} ${now.getFullYear()}</b>\n\n` +
        `🟢 <b>Pemasukan:</b> <code>${formatRupiah(incomeTotal)}</code>\n` +
        `🔴 <b>Pengeluaran:</b> <code>${formatRupiah(expenseTotal)}</code>\n` +
        `💵 <b>Selisih (Net):</b> <code>${formatRupiah(incomeTotal - expenseTotal)}</code>\n\n` +
        `📝 Total: ${transactions.length} transaksi`;

    await sendTelegramMessage(chatId, rekapMsg, messageId, MAIN_MENU_KEYBOARD);
}

// Tampilkan Status Akun
async function handleShowStatus(chatId: number | string, senderId: string, clerkUserId: string | null, messageId?: number) {
    if (clerkUserId) {
        await sendTelegramMessage(
            chatId,
            `👤 <b>Status Akun Anda:</b>\n\n` +
            `• <b>Telegram ID:</b> <code>${senderId}</code>\n` +
            `• <b>Clerk User ID:</b> <code>${clerkUserId}</code>\n` +
            `• <b>Status:</b> 🟢 Terhubung\n\n` +
            `<i>Ketik /logout jika ingin memutuskan atau berganti akun.</i>`,
            messageId,
            MAIN_MENU_KEYBOARD
        );
    } else {
        await sendTelegramMessage(
            chatId,
            `👤 <b>Status Akun Anda:</b>\n\n` +
            `• <b>Telegram ID:</b> <code>${senderId}</code>\n` +
            `• <b>Status:</b> 🔴 Belum terhubung\n\n` +
            `Silakan kirimkan User ID Budgetly Anda untuk mulai mencatat keuangan.`,
            messageId
        );
    }
}

async function findLastVisibleTransaction(clerkUserId: string) {
    const [hiddenDepositTxIds, recent] = await Promise.all([
        getHiddenDepositTxIds(clerkUserId),
        db.transaction.findMany({
            where: { userId: clerkUserId },
            orderBy: { id: "desc" },
            take: 25,
        }),
    ]);
    return recent.find((t) => !isDepositPrincipalTransaction(t, hiddenDepositTxIds)) || null;
}

// Tampilkan Info Transaksi Terakhir & Panduan /revisi
async function handleShowRevisiPrompt(chatId: number | string, clerkUserId: string, messageId?: number) {
    await sendChatAction(chatId, "typing");
    const lastTx = await findLastVisibleTransaction(clerkUserId);

    if (!lastTx) {
        await sendTelegramMessage(
            chatId,
            "⚠️ <b>Belum Ada Transaksi</b>\n\nAnda belum memiliki transaksi yang tercatat untuk direvisi.",
            messageId,
            MAIN_MENU_KEYBOARD
        );
        return;
    }

    const tDate = new Date(lastTx.date);
    const dateStr = formatTanggalIndo(tDate);
    const isIncome = lastTx.type === "income";

    const msg = `🔍 <b>Transaksi Terakhir Anda:</b>\n\n` +
        `📝 <b>Keterangan:</b> ${lastTx.description}\n` +
        `💰 <b>Nominal:</b> <code>${formatRupiah(lastTx.amount)}</code>\n` +
        `🏷️ <b>Tipe:</b> ${isIncome ? "🟢 Pemasukan" : "🔴 Pengeluaran"}\n` +
        `🏦 <b>Akun:</b> ${lastTx.account || "Lainnya"}\n` +
        `📁 <b>Kategori:</b> ${lastTx.category || "Lainnya"}\n` +
        `📅 <b>Tanggal:</b> ${dateStr}\n\n` +
        `💡 <b>Cara Merevisi:</b>\n` +
        `Ketik <code>/revisi [koreksi Anda]</code>\n\n` +
        `<b>Contoh koreksi:</b>\n` +
        `• <code>/revisi 35rb</code> <i>(Hanya ubah nominal)</i>\n` +
        `• <code>/revisi pake Mandiri</code> <i>(Hanya ubah rekening)</i>\n` +
        `• <code>/revisi makan soto 30rb pake Jago</code> <i>(Ubah data lengkap)</i>\n` +
        `• <code>/revisi kemarin</code> <i>(Hanya ubah tanggal)</i>\n\n` +
        `Atau klik tombol di bawah jika ingin membatalkan/menghapus transaksi ini:`;

    const keyboard = {
        inline_keyboard: [
            [
                { text: "🗑️ Batalkan / Hapus Transaksi Ini", callback_data: `revisi_delete_${lastTx.id}` }
            ],
            [
                { text: "📜 Lihat Riwayat", callback_data: "cmd_riwayat" },
                { text: "📋 Menu Utama", callback_data: "cmd_menu" }
            ]
        ]
    };

    await sendTelegramMessage(chatId, msg, messageId, keyboard);
}

// Hapus / Batalkan Transaksi
async function handleDeleteTransaction(chatId: number | string, clerkUserId: string, txId?: number, messageId?: number) {
    await sendChatAction(chatId, "typing");

    let targetTx = null;
    if (txId) {
        targetTx = await db.transaction.findFirst({
            where: { id: txId, userId: clerkUserId },
        });
    }
    if (!targetTx) {
        targetTx = await findLastVisibleTransaction(clerkUserId);
    }

    if (!targetTx) {
        await sendTelegramMessage(chatId, "⚠️ Tidak ada transaksi yang dapat dihapus.", messageId, MAIN_MENU_KEYBOARD);
        return;
    }

    const isTransfer = targetTx.description.startsWith("Transfer ke ") || targetTx.description.startsWith("Transfer dari ");
    if (isTransfer) {
        // Hapus kedua transaksi transfer dan biaya admin jika ada (dalam rentang 5 detik)
        const related = await db.transaction.findMany({
            where: {
                userId: clerkUserId,
                createdAt: {
                    gte: new Date(targetTx.createdAt.getTime() - 5000),
                    lte: new Date(targetTx.createdAt.getTime() + 5000),
                },
            },
        });
        const idsToDelete = related.map(t => t.id);
        await db.transaction.deleteMany({
            where: { id: { in: idsToDelete } },
        });

        const replyMsg = `🗑️ <b>Transfer Berhasil Dibatalkan!</b>\n\n` +
            `• <b>Keterangan:</b> ${targetTx.description}\n` +
            `• <b>Nominal:</b> <code>${formatRupiah(targetTx.amount)}</code>\n\n` +
            `✅ <i>Catatan transfer beserta saldo rekening terkait telah dibatalkan dari Budgetly.</i>`;
        await sendTelegramMessage(chatId, replyMsg, messageId, MAIN_MENU_KEYBOARD);
        return;
    }

    // Transaksi tunggal
    await db.transaction.delete({
        where: { id: targetTx.id },
    });

    const replyMsg = `🗑️ <b>Transaksi Berhasil Dihapus!</b>\n\n` +
        `• <b>Keterangan:</b> ${targetTx.description}\n` +
        `• <b>Nominal:</b> <code>${formatRupiah(targetTx.amount)}</code>\n` +
        `• <b>Akun:</b> ${targetTx.account || "Lainnya"}\n\n` +
        `✅ <i>Catatan transaksi telah dihapus dari Budgetly.</i>`;
    await sendTelegramMessage(chatId, replyMsg, messageId, MAIN_MENU_KEYBOARD);
}

// Proses Revisi Cerdas dengan AI
async function handlePerformRevision(chatId: number | string, clerkUserId: string, revisionInstruction: string, messageId?: number) {
    await sendChatAction(chatId, "typing");

    const lastTx = await findLastVisibleTransaction(clerkUserId);

    if (!lastTx) {
        await sendTelegramMessage(chatId, "⚠️ Belum ada transaksi yang dapat direvisi.", messageId);
        return;
    }

    if (/^(hapus|batal|delete|cancel)$/i.test(revisionInstruction.trim())) {
        await handleDeleteTransaction(chatId, clerkUserId, lastTx.id, messageId);
        return;
    }

    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];
    const daysIndo = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
    const currentDayName = daysIndo[now.getDay()];

    const isTransfer = lastTx.description.startsWith("Transfer ke ") || lastTx.description.startsWith("Transfer dari ");

    if (isTransfer) {
        const related = await db.transaction.findMany({
            where: {
                userId: clerkUserId,
                createdAt: {
                    gte: new Date(lastTx.createdAt.getTime() - 5000),
                    lte: new Date(lastTx.createdAt.getTime() + 5000),
                },
            },
            orderBy: { id: "asc" },
        });

        const expenseTx = related.find(t => t.type === "expense" && t.description.startsWith("Transfer ke "));
        const incomeTx = related.find(t => t.type === "income" && t.description.startsWith("Transfer dari "));
        const adminTx = related.find(t => t.type === "expense" && t.category === "Biaya Admin & Pajak");

        if (expenseTx && incomeTx) {
            const prompt = `Kamu adalah asisten pencatat keuangan Budgetly.
Pengguna ingin MEREVISI transaksi TRANSFER antar rekening/e-wallet terakhirnya karena salah ketik.

DATA TRANSFER SAAT INI:
- Nominal: ${expenseTx.amount}
- Dari Akun: ${expenseTx.account}
- Ke Akun: ${incomeTx.account}
- Biaya Admin: ${adminTx ? adminTx.amount : 0}
- Tanggal: ${new Date(expenseTx.date).toISOString().split("T")[0]}

Daftar Akun yang Dikenal: ${ACCOUNT_OPTIONS.join(", ")}
Hari Ini: ${currentDayName}, ${todayStr}

INSTRUKSI KOREKSI PENGGUNA:
"${revisionInstruction}"

ATURAN REVISI TRANSFER:
1. Perbarui nilai field yang diminta diubah oleh pengguna. Jika tidak disebutkan, pertahankan data saat ini.
2. Jika pengguna menyebut biaya admin baru (misal "admin 7500", "tanpa admin", "admin 0"), perbarui "adminFee".
3. Format JSON MURNI:
{
  "amount": number (nominal transfer baru tanpa admin),
  "fromAccount": string (akun pengirim),
  "toAccount": string (akun penerima),
  "adminFee": number (biaya admin, 0 jika tidak ada),
  "date": string (format YYYY-MM-DD)
}

KEMBALIKAN HANYA JSON MURNI TANPA BACKTICK, TANPA MARKDOWN.`;

            let geminiRes = "";
            try {
                geminiRes = await generateGeminiContent(prompt);
            } catch (err) {
                console.error("[Telegram Revision Error]:", err);
                await sendTelegramMessage(chatId, "❌ Gagal memproses revisi dengan AI. Silakan coba lagi.", messageId);
                return;
            }

            let cleaned = geminiRes.trim();
            if (cleaned.startsWith("```")) {
                cleaned = cleaned.replace(/```(?:json)?\n?/g, "").replace(/```$/g, "").trim();
            }

            try {
                const parsed = JSON.parse(cleaned);
                const newAmount = Number(parsed.amount) || expenseTx.amount;
                const newFrom = parsed.fromAccount || expenseTx.account || "Lainnya";
                const newTo = parsed.toAccount || incomeTx.account || "Lainnya";
                const newAdminFee = parsed.adminFee !== undefined ? Number(parsed.adminFee) : (adminTx ? adminTx.amount : 0);
                const newDate = parsed.date ? new Date(parsed.date) : expenseTx.date;

                const ops: Prisma.PrismaPromise<unknown>[] = [
                    db.transaction.update({
                        where: { id: expenseTx.id },
                        data: {
                            description: `Transfer ke ${newTo}`,
                            amount: newAmount,
                            account: newFrom,
                            date: newDate,
                        },
                    }),
                    db.transaction.update({
                        where: { id: incomeTx.id },
                        data: {
                            description: `Transfer dari ${newFrom}`,
                            amount: newAmount,
                            account: newTo,
                            date: newDate,
                        },
                    }),
                ];

                if (newAdminFee > 0) {
                    if (adminTx) {
                        ops.push(
                            db.transaction.update({
                                where: { id: adminTx.id },
                                data: {
                                    description: `Biaya Admin Transfer ke ${newTo}`,
                                    amount: newAdminFee,
                                    account: newFrom,
                                    date: newDate,
                                },
                            })
                        );
                    } else {
                        ops.push(
                            db.transaction.create({
                                data: {
                                    description: `Biaya Admin Transfer ke ${newTo}`,
                                    amount: newAdminFee,
                                    type: "expense",
                                    account: newFrom,
                                    category: "Biaya Admin & Pajak",
                                    date: newDate,
                                    userId: clerkUserId,
                                },
                            })
                        );
                    }
                } else if (adminTx) {
                    ops.push(
                        db.transaction.delete({
                            where: { id: adminTx.id },
                        })
                    );
                }

                await db.$transaction(ops);

                let replyMsg = `✏️ <b>Transfer Berhasil Direvisi!</b>\n\n` +
                    `📤 <b>Keluar:</b> <code>${formatRupiah(newAmount)}</code> (${newFrom})\n` +
                    `📥 <b>Masuk:</b> <code>${formatRupiah(newAmount)}</code> (${newTo})\n`;

                if (newAdminFee > 0) {
                    replyMsg += `💸 <b>Biaya Admin:</b> <code>${formatRupiah(newAdminFee)}</code> (${newFrom})\n` +
                        `💳 <b>Total Terpotong:</b> <code>${formatRupiah(newAmount + newAdminFee)}</code>\n`;
                }
                replyMsg += `📅 <b>Tanggal:</b> ${formatTanggalIndo(newDate)}\n\n` +
                    `✅ <i>Saldo dan riwayat transfer telah disesuaikan di Budgetly.</i>`;

                await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
                return;
            } catch {
                await sendTelegramMessage(chatId, "⚠️ Gagal membaca format revisi. Coba contoh: <i>'/revisi 75rb'</i> atau <i>'/revisi dari BCA ke GoPay 50rb'</i>", messageId);
                return;
            }
        }
    }

    // Transaksi tunggal (non-transfer)
    const prompt = `Kamu adalah asisten pencatat keuangan Budgetly.
Pengguna ingin MEREVISI transaksi keuangan terakhirnya yang salah ketik / salah catat.

DATA TRANSAKSI SAAT INI:
- Keterangan: "${lastTx.description}"
- Nominal: ${lastTx.amount}
- Tipe: "${lastTx.type}" (expense / income)
- Akun: "${lastTx.account || "Lainnya"}"
- Kategori: "${lastTx.category || "Lainnya"}"
- Tanggal: "${new Date(lastTx.date).toISOString().split("T")[0]}"

Daftar Akun yang Dikenal: ${ACCOUNT_OPTIONS.join(", ")}
Daftar Kategori: ${CATEGORY_OPTIONS.join(", ")}
Hari Ini: ${currentDayName}, ${todayStr}

INSTRUKSI REVISI PENGGUNA:
"${revisionInstruction}"

ATURAN REVISI:
1. Perbarui HANYA data yang ingin dikoreksi/diubah pengguna. Data yang tidak disebutkan gunakan data saat ini.
2. Jika pengguna menyebut nominal (misal "35rb", "50000"), ubah "amount".
3. Jika pengguna menyebut nama akun (misal "pake bca", "ganti ke mandiri"), ubah "account".
4. Jika pengguna menyebut keterangan belanja baru, ubah "description".
5. Jika pengguna menyebut kategori baru, ubah "category".
6. Jika pengguna menyebut keterangan waktu (misal "kemarin"), hitung tanggal baru dan ubah "date".
7. Format JSON MURNI:
{
  "description": string,
  "amount": number,
  "type": "expense" | "income",
  "account": string,
  "category": string,
  "date": string (format YYYY-MM-DD)
}

KEMBALIKAN HANYA JSON MURNI TANPA BACKTICK, TANPA MARKDOWN.`;

    let geminiRes = "";
    try {
        geminiRes = await generateGeminiContent(prompt);
    } catch (err) {
        console.error("[Telegram Revision Error]:", err);
        await sendTelegramMessage(chatId, "❌ Gagal memproses revisi dengan AI. Silakan coba lagi.", messageId);
        return;
    }

    let cleaned = geminiRes.trim();
    if (cleaned.startsWith("```")) {
        cleaned = cleaned.replace(/```(?:json)?\n?/g, "").replace(/```$/g, "").trim();
    }

    try {
        const parsed = JSON.parse(cleaned);
        const newAmount = Number(parsed.amount) || lastTx.amount;
        const newDesc = parsed.description || lastTx.description;
        const newType = parsed.type === "income" ? "income" : "expense";
        const newAccount = parsed.account && ACCOUNT_OPTIONS.includes(parsed.account) ? parsed.account : (parsed.account || lastTx.account || "Lainnya");
        const newCategory = parsed.category && CATEGORY_OPTIONS.includes(parsed.category) ? parsed.category : (lastTx.category || "Lainnya");
        const newDate = parsed.date ? new Date(parsed.date) : lastTx.date;

        const updatedTx = await db.transaction.update({
            where: { id: lastTx.id },
            data: {
                description: newDesc,
                amount: newAmount,
                type: newType,
                account: newAccount,
                category: newCategory,
                date: newDate,
            },
        });

        const descChanged = lastTx.description !== updatedTx.description;
        const amountChanged = lastTx.amount !== updatedTx.amount;
        const accChanged = (lastTx.account || "Lainnya") !== (updatedTx.account || "Lainnya");
        const typeChanged = lastTx.type !== updatedTx.type;

        const replyMsg = `✏️ <b>Transaksi Berhasil Direvisi!</b>\n\n` +
            `📝 <b>Keterangan:</b> ${updatedTx.description}${descChanged ? ` <i>(sebelumnya: "${lastTx.description}")</i>` : ""}\n` +
            `💰 <b>Nominal:</b> <code>${formatRupiah(updatedTx.amount)}</code>${amountChanged ? ` <i>(sebelumnya: ${formatRupiah(lastTx.amount)})</i>` : ""}\n` +
            `🏷️ <b>Tipe:</b> ${updatedTx.type === "income" ? "🟢 Pemasukan" : "🔴 Pengeluaran"}${typeChanged ? ` <i>(diubah dari ${lastTx.type === "income" ? "Pemasukan" : "Pengeluaran"})</i>` : ""}\n` +
            `🏦 <b>Akun:</b> ${updatedTx.account || "Lainnya"}${accChanged ? ` <i>(sebelumnya: ${lastTx.account || "Lainnya"})</i>` : ""}\n` +
            `📁 <b>Kategori:</b> ${updatedTx.category || "Lainnya"}\n` +
            `📅 <b>Tanggal:</b> ${formatTanggalIndo(new Date(updatedTx.date))}\n\n` +
            `✅ <i>Catatan di dashboard Budgetly Anda sudah otomatis terupdate.</i>`;

        await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
    } catch {
        await sendTelegramMessage(chatId, "⚠️ Format revisi tidak dapat dipahami. Coba contoh: <i>'/revisi 35rb'</i> atau <i>'/revisi pake Mandiri'</i>", messageId);
    }
}

// Endpoint GET untuk mengecek status webhook & mendaftarkan command otomatis
export async function GET() {
    let commandsResult = false;
    if (BOT_TOKEN) {
        commandsResult = await registerTelegramCommands();
    }
    return NextResponse.json({
        status: "active",
        botConfigured: Boolean(BOT_TOKEN),
        geminiConfigured: Boolean(GEMINI_API_KEY),
        allowedUserConfigured: Boolean(ALLOWED_TELEGRAM_ID),
        clerkUserConfigured: Boolean(CLERK_USER_ID),
        commandsRegistered: commandsResult,
        message: "Budgetly Telegram Webhook is running with multi-user and revision support."
    });
}

export async function POST(req: NextRequest) {
    try {
        const body = await req.json();

        // Telegram dapat mengirim ulang update yang sama jika respons sebelumnya
        // tidak diterima tepat waktu. Catat update_id untuk mencegah transaksi
        // dan balasan ganda.
        const isNewUpdate = await claimTelegramUpdate(body.update_id);
        if (!isNewUpdate) {
            return NextResponse.json({ ok: true });
        }

        // Registrasi command tidak memblokir pemrosesan pesan
        void ensureCommandsRegistered();

        // ==========================================
        // HANDLE CALLBACK QUERY (Klik Tombol Inline)
        // ==========================================
        if (body.callback_query) {
            const callbackQuery = body.callback_query;
            const callbackId = callbackQuery.id;
            const chatId = callbackQuery.message?.chat?.id;
            const senderId = callbackQuery.from?.id ? String(callbackQuery.from.id) : "";
            const data = callbackQuery.data || "";

            await answerCallbackQuery(callbackId);

            if (!chatId) return NextResponse.json({ ok: true });

            const activeClerkUserId = await getLinkedClerkUserId(senderId);
            if (!activeClerkUserId) {
                await sendTelegramMessage(chatId, "⚠️ Akun Telegram Anda belum terhubung. Silakan login dengan mengirimkan User ID Budgetly Anda.");
                return NextResponse.json({ ok: true });
            }

            if (data === "cmd_saldo") {
                await handleShowSaldo(chatId, activeClerkUserId);
            } else if (data === "cmd_deposito") {
                await handleShowDeposits(chatId, activeClerkUserId);
            } else if (data === "cmd_investasi") {
                await handleShowInvestments(chatId, activeClerkUserId);
            } else if (data === "cmd_rekap") {
                await handleShowRekap(chatId, activeClerkUserId);
            } else if (data === "cmd_riwayat") {
                await handleShowHistory(chatId, activeClerkUserId);
            } else if (data === "cmd_bantuan") {
                await handleShowHelp(chatId, activeClerkUserId);
            } else if (data === "cmd_status") {
                await handleShowStatus(chatId, senderId, activeClerkUserId);
            } else if (data === "cmd_menu") {
                await handleShowMenu(chatId, activeClerkUserId);
            } else if (data === "cmd_revisi") {
                await handleShowRevisiPrompt(chatId, activeClerkUserId);
            } else if (data.startsWith("revisi_delete_")) {
                const txIdStr = data.replace("revisi_delete_", "");
                const txId = parseInt(txIdStr, 10);
                await handleDeleteTransaction(chatId, activeClerkUserId, txId);
            }

            return NextResponse.json({ ok: true });
        }

        const message = body.message;
        if (!message || !message.chat) {
            return NextResponse.json({ ok: true });
        }

        const chatId = message.chat.id;
        const senderId = message.from?.id ? String(message.from.id) : "";
        const senderUsername = message.from?.username || message.from?.first_name || "";
        const messageId = message.message_id;

        const text = message.text?.trim() || "";
        const photo = message.photo;
        const caption = message.caption?.trim() || "";

        // 1. Cek apakah pesan adalah permintaan Login / Pairing Clerk ID
        const loginPrefixMatch = text.match(/^\/(?:login|start)\s+(user_[a-zA-Z0-9_-]+)/i);
        const directClerkIdMatch = text.match(/^(user_[a-zA-Z0-9_-]{10,})$/i);
        const pairingClerkId = loginPrefixMatch ? loginPrefixMatch[1] : (directClerkIdMatch ? directClerkIdMatch[1] : null);

        if (pairingClerkId) {
            await sendChatAction(chatId, "typing");
            const success = await linkTelegramUser(senderId, pairingClerkId, senderUsername);

            if (success) {
                const welcomeMsg = `🎉 <b>Akun Berhasil Dihubungkan!</b>

Halo <b>${senderUsername || "Teman"}</b>, akun Telegram Anda sekarang telah tersambung dengan Budgetly:
👤 <b>User ID:</b> <code>${pairingClerkId}</code>

Sekarang Anda bisa langsung mencatat keuangan:
• <b>Catat Pengeluaran:</b> <i>"makan bakso 25rb pake bca"</i>
• <b>Catat Pemasukan:</b> <i>"gaji 10jt masuk mandiri"</i>
• <b>Transfer:</b> <i>"tf ke gopay dari jago 50rb"</i>
• <b>Tanggal Lampau:</b> <i>"kemarin beli bensin 35k tunai"</i>
• <b>Kirim Foto:</b> Screenshot struk / bukti transfer / QRIS
• <b>Revisi Transaksi:</b> <i>"/revisi"</i> jika salah ketik

Ketik <b>'/'</b> atau tombol menu di bawah untuk melihat pilihan perintah!`;
                await sendTelegramMessage(chatId, welcomeMsg, messageId, MAIN_MENU_KEYBOARD);
                return NextResponse.json({ ok: true });
            } else {
                await sendTelegramMessage(chatId, "❌ Gagal menghubungkan akun. Silakan coba lagi sebentar lagi.", messageId);
                return NextResponse.json({ ok: true });
            }
        }

        // 2. Command /logout untuk memutuskan akun
        if (text === "/logout") {
            await unlinkTelegramUser(senderId);
            await sendTelegramMessage(
                chatId,
                "👋 <b>Koneksi Akun Berhasil Diputuskan.</b>\n\nUntuk menghubungkan kembali atau mengganti akun, kirimkan User ID Budgetly Anda yang baru.",
                messageId
            );
            return NextResponse.json({ ok: true });
        }

        // 3. Command /status atau /whoami
        if (text === "/status" || text === "/whoami") {
            const currentLinkedId = await getLinkedClerkUserId(senderId);
            await handleShowStatus(chatId, senderId, currentLinkedId, messageId);
            return NextResponse.json({ ok: true });
        }

        // 4. Periksa apakah user sudah terhubung
        const activeClerkUserId = await getLinkedClerkUserId(senderId);

        // Jika BELUM terhubung, tampilkan panduan login
        if (!activeClerkUserId) {
            const needLoginMsg = `👋 <b>Selamat Datang di Budgetly Assistant Bot!</b>

Bot ini dapat membantu Anda mencatat keuangan secara otomatis ke dashboard Budgetly Anda.

🔐 <b>Langkah Mudah Menghubungkan Akun:</b>

1️⃣ Buka website <b>Budgetly</b> di browser Anda.
2️⃣ Di pojok kanan atas, klik tombol <b>"Bot Telegram"</b>.
3️⃣ Klik tombol <b>"Salin ID"</b> untuk menyalin User ID Anda.
4️⃣ Kirim User ID tersebut ke sini, contoh:
<code>/login user_2xxxxxxxxxxxxxxx</code>
<i>(atau langsung kirim User ID-nya saja)</i>

✨ <i>Cukup hubungkan 1 kali saja. Akun Anda akan tersimpan secara permanen dan tidak perlu login lagi di masa mendatang!</i>`;

            await sendTelegramMessage(chatId, needLoginMsg, messageId);
            return NextResponse.json({ ok: true });
        }

        // ==========================================
        // USER SUDAH TERHUBUNG (activeClerkUserId)
        // ==========================================

        // Handle Command: /menu atau "/"
        if (text === "/" || text === "/menu" || text.toLowerCase() === "menu") {
            await handleShowMenu(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /start, /help, /bantuan
        if (text === "/start" || text === "/help" || text === "/bantuan") {
            await handleShowHelp(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /riwayat
        if (text === "/riwayat" || text === "/history") {
            await handleShowHistory(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /saldo
        if (text === "/saldo") {
            await handleShowSaldo(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /deposito atau /deposit
        if (text === "/deposito" || text === "/deposit") {
            await handleShowDeposits(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /investasi atau /porto
        if (text === "/investasi" || text === "/porto" || text === "/portofolio" || text === "/invest") {
            await handleShowInvestments(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /rekap
        if (text === "/rekap") {
            await handleShowRekap(chatId, activeClerkUserId, messageId);
            return NextResponse.json({ ok: true });
        }

        // Handle Command: /revisi [koreksi]
        const revisiMatch = text.match(/^\/revisi(?:\s+(.+))?$/i);
        if (revisiMatch) {
            const revisionArg = revisiMatch[1]?.trim();
            if (!revisionArg) {
                await handleShowRevisiPrompt(chatId, activeClerkUserId, messageId);
            } else if (revisionArg.toLowerCase() === "hapus" || revisionArg.toLowerCase() === "batal") {
                await handleDeleteTransaction(chatId, activeClerkUserId, undefined, messageId);
            } else {
                await handlePerformRevision(chatId, activeClerkUserId, revisionArg, messageId);
            }
            return NextResponse.json({ ok: true });
        }

        // Handle Pesan yang diawali kata "revisi:" atau "ralat:"
        const ralatPrefixMatch = text.match(/^(?:revisi|ralat)\s*[:\-]?\s+(.+)$/i);
        if (ralatPrefixMatch) {
            const instruction = ralatPrefixMatch[1].trim();
            if (instruction.toLowerCase() === "hapus" || instruction.toLowerCase() === "batal") {
                await handleDeleteTransaction(chatId, activeClerkUserId, undefined, messageId);
            } else {
                await handlePerformRevision(chatId, activeClerkUserId, instruction, messageId);
            }
            return NextResponse.json({ ok: true });
        }

        // Handle Foto (Screenshot QRIS / Bukti Transfer / Struk)
        if (photo && photo.length > 0) {
            await sendChatAction(chatId, "typing");
            const highestResPhoto = photo[photo.length - 1];

            const fileRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${highestResPhoto.file_id}`);
            const fileJson = await fileRes.json();

            if (!fileJson.ok || !fileJson.result?.file_path) {
                await sendTelegramMessage(chatId, "❌ Gagal mengunduh gambar dari Telegram. Coba kirim ulang.", messageId);
                return NextResponse.json({ ok: true });
            }

            const imageFilePath = fileJson.result.file_path;
            const imageBlobRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${imageFilePath}`);
            const imageBuffer = await imageBlobRes.arrayBuffer();
            const base64Image = Buffer.from(imageBuffer).toString("base64");

            const prompt = `Kamu adalah asisten keuangan pintar Budgetly. Analisis gambar bukti transaksi / QRIS / struk transfer / nota belanja ini.

Daftar Akun yang Dikenal: ${ACCOUNT_OPTIONS.join(", ")}
Daftar Kategori: ${CATEGORY_OPTIONS.join(", ")}
Caption dari user (jika ada): "${caption}"

ATURAN ANALISIS:
1. Bukti pembayaran QRIS, struk kasir, atau bukti transfer keluar selalu merupakan "expense" (pengeluaran). Kecuali jika jelas-jelas terdapat keterangan dana masuk/diterima maka "income".
2. Jika merupakan transfer antar akun sendiri (misal dari rekening ke e-wallet pribadi yang sama-sama milik user):
   set "isTransfer": true, "fromAccount": nama akun pengirim, "toAccount": nama akun penerima.
3. Ekstrak data dalam format JSON murni:
{
  "isTransfer": boolean,
  "type": "expense" | "income",
  "amount": number (angka murni tanpa titik atau koma),
  "description": string (nama toko/merchant/keterangan transaksi, maks 45 karakter),
  "account": string (pilih yang paling cocok dari Daftar Akun, atau "Lainnya" jika tidak tertera),
  "toAccount": string (jika isTransfer true),
  "category": string (pilih yang paling cocok dari Daftar Kategori),
  "date": string (format YYYY-MM-DD, jika tanggal tidak terlihat gunakan ${new Date().toISOString().split("T")[0]})
}

Jika gambar sama sekali bukan bukti transaksi/struk, kembalikan:
{"error": "Gambar bukan bukti transaksi atau tidak dapat dibaca"}

KEMBALIKAN HANYA JSON MURNI TANPA BACKTICK, TANPA MARKDOWN.`;

            let geminiText = "";
            try {
                geminiText = await generateGeminiContent([
                    {
                        inlineData: {
                            data: base64Image,
                            mimeType: "image/jpeg",
                        },
                    },
                    prompt,
                ]);
            } catch (err: unknown) {
                console.error("[Telegram] Gemini Vision Error:", err);
                const errMsg = err instanceof Error ? err.message : "Error";
                await sendTelegramMessage(chatId, `❌ Gagal memproses gambar dengan AI: ${errMsg}`, messageId);
                return NextResponse.json({ ok: true });
            }

            let cleanedJson = geminiText;
            if (cleanedJson.startsWith("```")) {
                cleanedJson = cleanedJson.replace(/```(?:json)?\n?/g, "").replace(/```$/g, "").trim();
            }

            let parsedData: GeminiReceiptResult = {};
            try {
                parsedData = JSON.parse(cleanedJson) as GeminiReceiptResult;
            } catch {
                await sendTelegramMessage(chatId, "⚠️ Gambar tidak terbaca dengan jelas sebagai bukti transaksi.", messageId);
                return NextResponse.json({ ok: true });
            }

            if (parsedData.error) {
                await sendTelegramMessage(chatId, `⚠️ ${parsedData.error}`, messageId);
                return NextResponse.json({ ok: true });
            }

            const transDate = parsedData.date ? new Date(parsedData.date) : new Date();
            const amount = Number(parsedData.amount) || 0;

            if (amount <= 0) {
                await sendTelegramMessage(chatId, "⚠️ Nominal transaksi pada gambar tidak terdeteksi atau 0.", messageId);
                return NextResponse.json({ ok: true });
            }

            // Jika terdeteksi transfer antar akun sendiri
            if (parsedData.isTransfer && parsedData.account && parsedData.toAccount) {
                const fromAcc = ACCOUNT_OPTIONS.includes(parsedData.account) ? parsedData.account : "Lainnya";
                const toAcc = ACCOUNT_OPTIONS.includes(parsedData.toAccount) ? parsedData.toAccount : "Lainnya";

                await db.$transaction([
                    db.transaction.create({
                        data: {
                            description: `Transfer ke ${toAcc}`,
                            amount: amount,
                            type: "expense",
                            account: fromAcc,
                            category: "Top Up & Tabungan",
                            date: transDate,
                            userId: activeClerkUserId,
                        },
                    }),
                    db.transaction.create({
                        data: {
                            description: `Transfer dari ${fromAcc}`,
                            amount: amount,
                            type: "income",
                            account: toAcc,
                            category: "Top Up & Tabungan",
                            date: transDate,
                            userId: activeClerkUserId,
                        },
                    }),
                ]);

                const replyMsg = `✅ <b>Transfer Berhasil Dicatat dari Bukti Struk!</b>\n\n` +
                    `📤 <b>Keluar:</b> <code>${formatRupiah(amount)}</code> (${fromAcc})\n` +
                    `📥 <b>Masuk:</b> <code>${formatRupiah(amount)}</code> (${toAcc})\n` +
                    `📁 <b>Kategori:</b> Top Up & Tabungan\n` +
                    `📅 <b>Tanggal:</b> ${formatTanggalIndo(transDate)}\n\n` +
                    `💡 <i>Salah ketik? Ketik /revisi untuk perbaiki atau membatalkan.</i>`;

                await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
                return NextResponse.json({ ok: true });
            }

            // Transaksi pengeluaran/pemasukan biasa (misal QRIS belanja)
            const type = parsedData.type === "income" ? "income" : "expense";
            const account = parsedData.account && ACCOUNT_OPTIONS.includes(parsedData.account) ? parsedData.account : (parsedData.account || "Lainnya");
            const category = parsedData.category && CATEGORY_OPTIONS.includes(parsedData.category) ? parsedData.category : "Lainnya";
            const description = parsedData.description || (type === "expense" ? "Pembayaran QRIS" : "Pemasukan");

            await db.transaction.create({
                data: {
                    description,
                    amount,
                    type,
                    account,
                    category,
                    date: transDate,
                    userId: activeClerkUserId,
                },
            });

            const replyMsg = `${type === "expense" ? "💸 <b>Pengeluaran Berhasil Dicatat dari Bukti/QRIS!</b>" : "🎉 <b>Pemasukan Berhasil Dicatat!</b>"}\n\n` +
                `📝 <b>Keterangan:</b> ${description}\n` +
                `💰 <b>Nominal:</b> <code>${formatRupiah(amount)}</code>\n` +
                `🏦 <b>Akun:</b> ${account}\n` +
                `📁 <b>Kategori:</b> ${category}\n` +
                `📅 <b>Tanggal:</b> ${formatTanggalIndo(transDate)}\n\n` +
                `💡 <i>Salah ketik? Ketik /revisi untuk perbaiki atau membatalkan.</i>`;

            await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
            return NextResponse.json({ ok: true });
        }

        // Handle Chat Teks (NLP Gemini)
        if (text) {
            await sendChatAction(chatId, "typing");
            const now = new Date();
            const todayStr = now.toISOString().split("T")[0];
            const daysIndo = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
            const currentDayName = daysIndo[now.getDay()];

            const prompt = `Kamu adalah asisten pencatat keuangan cerdas untuk aplikasi Budgetly.
Tugasmu adalah menganalisis pesan pengguna: "${text}"

Daftar Akun yang Dikenal: ${ACCOUNT_OPTIONS.join(", ")}
Daftar Kategori: ${CATEGORY_OPTIONS.join(", ")}
Hari Ini: ${currentDayName}, ${todayStr}

ATURAN TANGGAL & WAKTU:
- Analisis apakah pengguna menyebutkan keterangan waktu:
  - "kemarin": hitung tanggal H-1 dari hari ini.
  - "kemarin lusa" / "2 hari lalu": hitung tanggal H-2 dari hari ini.
  - "3 hari lalu": hitung tanggal H-3 dari hari ini.
  - Jika menyebut hari tertentu (misal "senin kemarin", "minggu lalu"), hitung tanggal hari tersebut yang paling dekat ke belakang.
  - Jika menyebut tanggal spesifik (misal "tanggal 2", "tgl 4 kemarin"), sesuaikan dengan bulan dan tahun saat ini (${todayStr}).
  - Jika tidak ada keterangan waktu: gunakan tanggal hari ini: "${todayStr}".
- Masukkan ke field "date" dalam format "YYYY-MM-DD".

KEMUNGKINAN INTENT:
1. "revision": Jika pengguna bermaksud merevisi, meralat, atau mengoreksi transaksi terakhirnya karena salah ketik, salah nominal, salah akun, atau salah catat.
   Contoh: "ralat tadi 35rb", "eh salah nominalnya 50000", "salah tadi pake BCA bukan Jago", "revisi ganti jadi 25rb"
   Format JSON:
   {
     "action": "revision",
     "instruction": string (instruksi koreksi dari pengguna)
   }

2. "history": Jika user meminta melihat riwayat, transaksi terakhir, catatan keuangan lalu.
   Contoh: "lihat riwayat", "riwayat terakhir", "history transaksi", "rekap transaksi terakhir", "transaksi kemaren kemaren"
   Format JSON:
   {
     "action": "history"
   }

3. "transfer": Pemindahan dana, top-up, setor tunai, tarik tunai, tukar uang, atau tf antar akun/rekening/dompet digital/uang tunai.
   Bisa menyertakan biaya admin (misal "ada admin 7500", "admin 2500", "biaya 1000", "kena admin 6500").
   Contoh:
   - "tf ke jago dari bri 300k ada admin 7500" -> action: "transfer", amount: 300000, fromAccount: "BRI", toAccount: "Jago", adminFee: 7500, description: "Transfer ke Jago"
   - "transfer dari bri ke jago 300rb admin 7500" -> action: "transfer", amount: 300000, fromAccount: "BRI", toAccount: "Jago", adminFee: 7500, description: "Transfer ke Jago"
   - "tf bri ke jago 300rb kena admin 7500" -> action: "transfer", amount: 300000, fromAccount: "BRI", toAccount: "Jago", adminFee: 7500, description: "Transfer ke Jago"
   - "tf ke gopay dari jago 50rb" -> action: "transfer", amount: 50000, fromAccount: "Jago", toAccount: "GoPay", adminFee: 0
   - "kemarin transfer dari bca ke jago 100k" -> action: "transfer", amount: 100000, fromAccount: "BCA", toAccount: "Jago", adminFee: 0
   - "top up shopeepay 20rb pake bca admin 1000" -> action: "transfer", amount: 20000, fromAccount: "BCA", toAccount: "ShopeePay", adminFee: 1000
   - "kemarin ada uang masuk 50000 ke jago karena tuker uang tunai" -> fromAccount: "Uang Tunai", toAccount: "Jago", description: "Tukar uang tunai ke Jago"
   - "tukar tunai 50rb ke jago" -> fromAccount: "Uang Tunai", toAccount: "Jago"
   - "tarik tunai 100rb dari bca" -> fromAccount: "BCA", toAccount: "Uang Tunai"
   - "setor tunai 200rb ke mandiri" -> fromAccount: "Uang Tunai", toAccount: "Mandiri"
   Format JSON:
   {
     "action": "transfer",
     "amount": number (angka nominal tanpa biaya admin, misal 300000),
     "fromAccount": string (pilih akun sumber dari Daftar Akun yang Dikenal, misal "BRI"),
     "toAccount": string (pilih akun tujuan dari Daftar Akun yang Dikenal, misal "Jago"),
     "adminFee": number (jika ada biaya admin isi angka misal 7500, jika tidak ada isi 0),
     "description": string (keterangan singkat, misal "Transfer ke Jago"),
     "date": string (format YYYY-MM-DD)
   }

4. "investment": Pencatatan portofolio investasi / pembelian aset investasi seperti saham, reksa dana, emas, crypto, obligasi, deposito, SBN.
   Contoh:
   - "investasi bibit reksa dana 500rb" -> investmentName: "Reksa Dana", investmentPlatform: "Bibit", investmentType: "Reksa Dana", amount: 500000
   - "beli saham bbca di stockbit 1.5jt pake bca" -> investmentName: "BBCA", investmentPlatform: "Stockbit", investmentType: "Saham", amount: 1500000, fundingAccount: "BCA"
   - "investasi emas 500k di pegadaian" -> investmentName: "Emas", investmentPlatform: "Emas", investmentType: "Emas", amount: 500000
   - "beli crypto btc 1jt di indodax pake jago" -> investmentName: "Bitcoin", investmentPlatform: "Indodax", investmentType: "Crypto", amount: 1000000, fundingAccount: "Jago"
   - "nabung saham 500rb di ajaib" -> investmentName: "Saham", investmentPlatform: "Ajaib", investmentType: "Saham", amount: 500000
   - "beli 10 lot bbri di ajaib 4.5jt pake mandiri" -> investmentName: "BBRI", investmentPlatform: "Ajaib", investmentType: "Saham", amount: 4500000, investmentUnits: 10, fundingAccount: "Mandiri"
   - "beli emas antam 2 gram 2.6jt di bca" -> investmentName: "Emas Antam", investmentPlatform: "Emas", investmentType: "Emas", amount: 2600000, investmentUnits: 2, fundingAccount: "BCA"
   - "investasi sbn sr021 2jt di bca" -> investmentName: "SBN SR021", investmentPlatform: "BCA", investmentType: "Obligasi", amount: 2000000, fundingAccount: "BCA"
   - "deposito jago 5jt tenor 3 bulan bunga 6%" -> investmentName: "Deposito Jago", investmentPlatform: "Jago", investmentType: "Deposito", amount: 5000000, tenor: "3m", interestRate: 6, taxRate: 20, startDate: "${todayStr}", deductFromAccount: true
   - "deposit bank saqu 2jt 1 bulan bunga 6.5% mulai kemarin" -> investmentName: "Deposito Bank Saqu", investmentPlatform: "Bank Saqu", investmentType: "Deposito", amount: 2000000, tenor: "1m", interestRate: 6.5, taxRate: 20, startDate: (tanggal H-1), deductFromAccount: true
   - "deposito krom bank 10jt 6 bulan bunga 8.75% tanpa pajak dari 2026-10-01" -> investmentName: "Deposito Krom Bank", investmentPlatform: "Krom Bank", investmentType: "Deposito", amount: 10000000, tenor: "6m", interestRate: 8.75, taxRate: 0, startDate: "2026-10-01", deductFromAccount: true
   - "deposito seabank 1jt 14 hari" -> investmentName: "Deposito SeaBank", investmentPlatform: "SeaBank", investmentType: "Deposito", amount: 1000000, tenor: "14d", startDate: "${todayStr}", deductFromAccount: true
   Format JSON:
   {
     "action": "investment",
     "investmentName": string (nama aset / emiten / produk, misal "BBCA", "Reksa Dana Sucorinvest", "Emas Antam", "Bitcoin", "Deposito Jago"),
     "investmentPlatform": string (pilih platform/bank digital: "Jago", "Bank Saqu", "Krom Bank", "SeaBank", "Superbank", "blu by BCA", "Neo Bank", "Allo Bank", "Bibit", "Stockbit", "Ajaib", "Emas", "Deposito", "Visa Jago", "Pluang", "Bareksa", "Indodax", "BCA", "Mandiri", "BRI", "BNI", "Permata", "Lainnya"),
     "investmentType": string (pilih salah satu: "Deposito", "Reksa Dana", "Saham", "Emas", "Crypto", "Obligasi", "Lainnya"),
     "amount": number (nominal rupiah yang diinvestasikan, misal 500000),
     "investmentUnits": number (opsional, jumlah unit/lot/gram jika disebutkan, jika tidak ada isi null),
     "fundingAccount": string (opsional, nama rekening/e-wallet sumber dana jika disebutkan misal "pake bca" -> "BCA", jika tidak ada isi null),
     "startDate": string (khusus Deposito, format YYYY-MM-DD tanggal mulai deposit, default "${todayStr}"),
     "tenor": string (khusus Deposito, pilih salah satu: "14d", "1m", "3m", "6m", "12m", atau null jika bukan deposito/tidak disebut),
     "interestRate": number (khusus Deposito, suku bunga % per tahun p.a. misal 6.5 atau 8.75, null jika tidak disebutkan),
     "taxRate": number (khusus Deposito, 0 jika user sebut "tanpa pajak"/"bebas pajak", selain itu 20),
     "deductFromAccount": boolean (khusus Deposito, true agar otomatis memotong saldo bank digital; false hanya jika user eksplisit bilang "jangan potong saldo"),
     "note": string (opsional, catatan tambahan),
     "date": string (format YYYY-MM-DD)
   }

5. "single": Catatan pengeluaran atau pemasukan biasa (bukan transfer antar akun, bukan investasi).
   - Pemasukan (type: "income"):
     Contoh: "gaji 10jt masuk mandiri", "ada uang masuk 100rb ke jago dari teman", "dapat bonus 200k di bca"
   - Pengeluaran (type: "expense"):
     Contoh: "kemarin saya makan bakso 25rb pake gopay", "kemarin keluar 50rb buat bensin", "2 hari lalu beli pulsa 50k bca", "beli kopi 25rb cash"
   Format JSON:
   {
     "action": "single",
     "type": "expense" | "income",
     "amount": number (angka nominal murni),
     "account": string (pilih dari Daftar Akun yang Dikenal, jika tidak disebutkan gunakan "Uang Tunai" atau "Lainnya"),
     "category": string (pilih kategori paling cocok dari Daftar Kategori),
     "description": string (keterangan pengeluaran/pemasukan),
     "date": string (format YYYY-MM-DD)
   }

6. "chat": Jika pesan hanya sapaan atau percakapan biasa dan bukan transaksi keuangan.
   Format JSON:
   {
     "action": "chat",
     "reply": string (balasan ramah dalam bahasa Indonesia)
   }

KEMBALIKAN HANYA JSON MURNI TANPA BACKTICK, TANPA MARKDOWN.`;

            let geminiReply = "";
            try {
                geminiReply = await generateGeminiContent(prompt);
            } catch (err: unknown) {
                console.error("[Telegram] Gemini Text Error:", err);
                const errMsg = err instanceof Error ? err.message : "Error";
                await sendTelegramMessage(chatId, `❌ Gagal memproses pesan: ${errMsg}`, messageId);
                return NextResponse.json({ ok: true });
            }

            let cleanedJson = geminiReply;
            if (cleanedJson.startsWith("```")) {
                cleanedJson = cleanedJson.replace(/```(?:json)?\n?/g, "").replace(/```$/g, "").trim();
            }

            let parsed: GeminiTextResult = {};
            try {
                parsed = JSON.parse(cleanedJson) as GeminiTextResult;
            } catch {
                await sendTelegramMessage(chatId, "⚠️ Maaf, saya tidak dapat memahami format transaksi tersebut. Coba contoh: <i>'kemarin makan bakso 25rb pake bca'</i> atau <i>'tf ke gopay dari jago 50rb'</i>", messageId);
                return NextResponse.json({ ok: true });
            }

            // Jika action == "revision"
            if (parsed.action === "revision") {
                await handlePerformRevision(chatId, activeClerkUserId, parsed.instruction || text, messageId);
                return NextResponse.json({ ok: true });
            }

            // Jika action == "history"
            if (parsed.action === "history") {
                await handleShowHistory(chatId, activeClerkUserId, messageId);
                return NextResponse.json({ ok: true });
            }

            // Jika action == "chat"
            if (parsed.action === "chat") {
                await sendTelegramMessage(chatId, parsed.reply || "Halo! Ada yang bisa saya bantu catat hari ini? Ketik '/' untuk melihat menu.", messageId, MAIN_MENU_KEYBOARD);
                return NextResponse.json({ ok: true });
            }

            const transDate = parsed.date ? new Date(parsed.date) : new Date();

            // Jika action == "transfer"
            if (parsed.action === "transfer") {
                const amount = Number(parsed.amount) || 0;
                const adminFee = Number(parsed.adminFee) || 0;
                const fromAccount = parsed.fromAccount && ACCOUNT_OPTIONS.includes(parsed.fromAccount) ? parsed.fromAccount : (parsed.fromAccount || "Lainnya");
                const toAccount = parsed.toAccount && ACCOUNT_OPTIONS.includes(parsed.toAccount) ? parsed.toAccount : (parsed.toAccount || "Lainnya");

                if (amount <= 0) {
                    await sendTelegramMessage(chatId, "⚠️ Nominal transfer tidak boleh 0.", messageId);
                    return NextResponse.json({ ok: true });
                }

                const transferOps = [
                    db.transaction.create({
                        data: {
                            description: parsed.description || `Transfer ke ${toAccount}`,
                            amount: amount,
                            type: "expense",
                            account: fromAccount,
                            category: "Top Up & Tabungan",
                            date: transDate,
                            userId: activeClerkUserId,
                        },
                    }),
                    db.transaction.create({
                        data: {
                            description: parsed.description || `Transfer dari ${fromAccount}`,
                            amount: amount,
                            type: "income",
                            account: toAccount,
                            category: "Top Up & Tabungan",
                            date: transDate,
                            userId: activeClerkUserId,
                        },
                    }),
                ];

                if (adminFee > 0) {
                    transferOps.push(
                        db.transaction.create({
                            data: {
                                description: `Biaya Admin Transfer ke ${toAccount}`,
                                amount: adminFee,
                                type: "expense",
                                account: fromAccount,
                                category: "Biaya Admin & Pajak",
                                date: transDate,
                                userId: activeClerkUserId,
                            },
                        })
                    );
                }

                await db.$transaction(transferOps);

                let replyMsg = `✅ <b>Transfer Berhasil Dicatat!</b>\n\n` +
                    `📤 <b>Keluar:</b> <code>${formatRupiah(amount)}</code> dari <b>${fromAccount}</b>\n` +
                    `📥 <b>Masuk:</b> <code>${formatRupiah(amount)}</code> ke <b>${toAccount}</b>\n`;

                if (adminFee > 0) {
                    replyMsg += `💸 <b>Biaya Admin:</b> <code>${formatRupiah(adminFee)}</code> <i>(terpotong dari ${fromAccount})</i>\n` +
                        `💳 <b>Total Terpotong dari ${fromAccount}:</b> <code>${formatRupiah(amount + adminFee)}</code>\n`;
                }
                replyMsg += `📁 <b>Kategori:</b> Top Up & Tabungan\n` +
                    `📅 <b>Tanggal:</b> ${formatTanggalIndo(transDate)}\n\n` +
                    `💡 <i>Salah ketik? Ketik /revisi untuk perbaiki atau membatalkan.</i>`;

                await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
                return NextResponse.json({ ok: true });
            }

            // Jika action == "investment"
            if (parsed.action === "investment") {
                const amount = Number(parsed.amount) || 0;
                if (amount <= 0) {
                    await sendTelegramMessage(chatId, "⚠️ Nominal investasi tidak boleh 0.", messageId);
                    return NextResponse.json({ ok: true });
                }

                const name = parsed.investmentName || "Investasi";
                const platform = parsed.investmentPlatform && INVESTMENT_PLATFORMS.includes(parsed.investmentPlatform) ? parsed.investmentPlatform : (parsed.investmentPlatform || "Lainnya");
                const type = parsed.investmentType && INVESTMENT_TYPES.includes(parsed.investmentType) ? parsed.investmentType : "Lainnya";
                const units = parsed.investmentUnits && parsed.investmentUnits > 0 ? Number(parsed.investmentUnits) : null;
                const explicitFundingAccount = parsed.fundingAccount && ACCOUNT_OPTIONS.includes(parsed.fundingAccount) ? parsed.fundingAccount : null;
                const isDeposit = type === "Deposito";
                const startDate = isDeposit ? normalizeDateUtc(parsed.startDate || parsed.date || new Date()) : null;
                const tenor = isDeposit ? normalizeTenorFromText(parsed.tenor) : null;
                const maturityDate = isDeposit && startDate && tenor ? calculateMaturityDate(startDate, tenor) : null;
                const interestRate = isDeposit && parsed.interestRate !== undefined && parsed.interestRate !== null && Number(parsed.interestRate) > 0
                    ? Number(parsed.interestRate)
                    : null;
                const taxRate = isDeposit
                    ? (parsed.taxRate !== undefined && parsed.taxRate !== null ? Number(parsed.taxRate) : 20)
                    : null;
                const shouldDeduct = isDeposit
                    ? parsed.deductFromAccount !== false
                    : Boolean(explicitFundingAccount);
                const fundingAccount = shouldDeduct
                    ? (explicitFundingAccount || (isDeposit ? platform : null))
                    : null;

                // Simpan portofolio + potong saldo rekening (maks sebesar saldo tersedia agar tidak minus)
                let deductedAmount = 0;
                let wasCapped = false;
                let createdInvId = 0;

                await db.$transaction(async (tx) => {
                    let transactionId: number | null = null;
                    if (fundingAccount) {
                        const cap = isDeposit
                            ? await computeCappedDeduction(tx, activeClerkUserId, fundingAccount, amount)
                            : { deductAmount: amount, availableBalance: amount, wasCapped: false };
                        deductedAmount = cap.deductAmount;
                        wasCapped = cap.wasCapped;

                        if (cap.deductAmount > 0) {
                            const createdTx = await tx.transaction.create({
                                data: {
                                    description: `${isDeposit ? "Deposito" : "Investasi"} ${name} (${platform})${cap.wasCapped ? " [Saldo habis]" : ""}`,
                                    amount: cap.deductAmount,
                                    type: "expense",
                                    account: fundingAccount,
                                    category: "Investasi & Saham",
                                    date: isDeposit && startDate ? startDate : transDate,
                                    userId: activeClerkUserId,
                                },
                            });
                            transactionId = createdTx.id;
                        }
                    }

                    const createdInv = await tx.investment.create({
                        data: {
                            userId: activeClerkUserId,
                            name,
                            platform,
                            type,
                            amount,
                            units: units ?? undefined,
                            note: parsed.note || null,
                            startDate,
                            tenor,
                            maturityDate,
                            interestRate,
                            taxRate,
                            fundingAccount,
                            transactionId,
                        },
                    });
                    createdInvId = createdInv.id;
                });

                const settledNow = isDeposit && maturityDate ? await settleMaturedDeposits(activeClerkUserId) : [];
                const autoSettled = settledNow.find((s) => s.investmentId === createdInvId);

                const interestBreakdown = isDeposit
                    ? calculateDepositInterest({
                        amount,
                        interestRate,
                        startDate,
                        maturityDate,
                        tenor,
                        taxRate,
                    })
                    : null;

                let replyMsg = isDeposit
                    ? `🏦 <b>Deposito Berhasil Dicatat!</b>\n\n`
                    : `📈 <b>Portofolio Investasi Berhasil Dicatat!</b>\n\n`;
                replyMsg += `🏷️ <b>Aset / Produk:</b> <b>${name}</b>\n` +
                    `🏢 <b>${isDeposit ? "Bank Digital" : "Platform"}:</b> ${platform}\n` +
                    `📊 <b>Tipe:</b> ${type}\n` +
                    `💰 <b>${isDeposit ? "Pokok" : "Nilai Investasi"}:</b> <code>${formatRupiah(amount)}</code>\n`;

                if (units) {
                    replyMsg += `📦 <b>Jumlah Unit:</b> ${units}\n`;
                }
                if (isDeposit && tenor) {
                    replyMsg += `⏳ <b>Tenor:</b> ${getTenorLabel(tenor)}\n`;
                }
                if (isDeposit && interestRate && interestBreakdown) {
                    replyMsg += `📈 <b>Bunga:</b> ${interestRate}% p.a. (${interestBreakdown.durationDays} hari)\n`;
                    replyMsg += `   • Kotor: <code>${formatRupiah(interestBreakdown.grossInterest)}</code>\n`;
                    if (interestBreakdown.taxRate > 0) {
                        replyMsg += `   • Pajak (${interestBreakdown.taxRate}%): <code>-${formatRupiah(interestBreakdown.taxAmount)}</code>\n`;
                    }
                    replyMsg += `   • <b>Bunga Bersih:</b> <code>+${formatRupiah(interestBreakdown.netInterest)}</code>\n`;
                    replyMsg += `💵 <b>Estimasi Total Cair:</b> <code>${formatRupiah(interestBreakdown.totalMaturityAmount)}</code>\n`;
                }
                if (isDeposit && startDate) {
                    replyMsg += `📅 <b>Tanggal Mulai:</b> ${formatDateIndoShort(startDate)}\n`;
                }
                if (isDeposit && maturityDate) {
                    replyMsg += `🎯 <b>Jatuh Tempo (Cair):</b> <b>${formatDateIndoShort(maturityDate)}</b>\n`;
                }
                if (fundingAccount) {
                    if (wasCapped) {
                        replyMsg += `🏦 <b>Sumber Dana:</b> Saldo <b>${fundingAccount}</b> dipotong <code>${formatRupiah(deductedAmount)}</code> (saldo menjadi <b>Rp 0</b>, tidak minus).\n`;
                    } else if (deductedAmount > 0) {
                        replyMsg += `🏦 <b>Sumber Dana:</b> Terpotong dari <b>${fundingAccount}</b> (Kategori: Investasi & Saham)\n`;
                    }
                }
                if (autoSettled) {
                    replyMsg += `✅ <b>Sudah Jatuh Tempo:</b> <code>${formatRupiah(autoSettled.totalPayout)}</code> otomatis masuk kembali ke <b>${autoSettled.payoutAccount}</b>!\n`;
                }
                replyMsg += isDeposit
                    ? `\n🔔 <i>Pengingat cair dikirim otomatis H-3, H-1, & hari-H. Ketik /deposito untuk cek semua deposito.</i>`
                    : `\n📅 <b>Tanggal:</b> ${formatTanggalIndo(transDate)}\n\n✅ <i>Portofolio telah tersimpan ke Budgetly. Ketik /investasi untuk melihat daftar aset Anda.</i>`;

                const invKeyboard = {
                    inline_keyboard: [
                        [
                            { text: "📈 Cek Portofolio", callback_data: "cmd_investasi" },
                            { text: "💳 Cek Saldo", callback_data: "cmd_saldo" }
                        ],
                        [
                            { text: "📋 Menu Utama", callback_data: "cmd_menu" }
                        ]
                    ]
                };

                await sendTelegramMessage(chatId, replyMsg, messageId, invKeyboard);
                return NextResponse.json({ ok: true });
            }

            // Jika action == "single"
            if (parsed.action === "single") {
                const amount = Number(parsed.amount) || 0;
                if (amount <= 0) {
                    await sendTelegramMessage(chatId, "⚠️ Nominal transaksi tidak boleh 0.", messageId);
                    return NextResponse.json({ ok: true });
                }

                const type = parsed.type === "income" ? "income" : "expense";
                const account = parsed.account && ACCOUNT_OPTIONS.includes(parsed.account) ? parsed.account : (parsed.account || "Uang Tunai");
                const category = parsed.category && CATEGORY_OPTIONS.includes(parsed.category) ? parsed.category : "Lainnya";
                const description = parsed.description || (type === "expense" ? "Pengeluaran" : "Pemasukan");

                await db.transaction.create({
                    data: {
                        description,
                        amount,
                        type,
                        account,
                        category,
                        date: transDate,
                        userId: activeClerkUserId,
                    },
                });

                const replyMsg = `${type === "income" ? "🎉 <b>Pemasukan Berhasil Dicatat!</b>" : "✅ <b>Pengeluaran Berhasil Dicatat!</b>"}\n\n` +
                    `📝 <b>Keterangan:</b> ${description}\n` +
                    `💰 <b>Nominal:</b> <code>${formatRupiah(amount)}</code>\n` +
                    `🏦 <b>Akun:</b> ${account}\n` +
                    `📁 <b>Kategori:</b> ${category}\n` +
                    `📅 <b>Tanggal:</b> ${formatTanggalIndo(transDate)}\n\n` +
                    `💡 <i>Salah ketik? Ketik /revisi untuk perbaiki atau membatalkan.</i>`;

                await sendTelegramMessage(chatId, replyMsg, messageId, QUICK_REVISI_KEYBOARD);
                return NextResponse.json({ ok: true });
            }
        }

        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        console.error("[Telegram Webhook] Global Error:", err);
        return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
}


