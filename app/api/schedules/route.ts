import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getCurrentWibPeriod } from "@/lib/account-presets";
import {
  executeAutoTransferNow,
  executeDueAutoTransfers,
} from "@/lib/auto-transfer";
import { notifyWhatsappAutoTransferExecuted } from "@/lib/fonnte";

const createSchema = z.object({
  name: z.string().min(1),
  fromAccount: z.string().min(1),
  toAccount: z.string().min(1),
  amount: z.number().positive(),
  dayOfMonth: z.number().int().min(1).max(31),
  transferType: z.enum(["internal", "external"]).default("internal"),
  category: z.string().optional(),
  active: z.boolean().default(true),
  runThisMonth: z.boolean().optional(),
});

const patchSchema = z.object({
  id: z.number().int().positive(),
  runNow: z.boolean().optional(),
  name: z.string().min(1).optional(),
  fromAccount: z.string().min(1).optional(),
  toAccount: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  transferType: z.enum(["internal", "external"]).optional(),
  category: z.string().optional(),
  active: z.boolean().optional(),
});

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const executed = await executeDueAutoTransfers(user.id);
  if (executed.length > 0) {
    await notifyWhatsappAutoTransferExecuted(executed).catch((err) =>
      console.error("[Schedules GET] WA notify error:", err)
    );
  }

  return NextResponse.json(
    await db.schedule.findMany({
      where: { userId: user.id },
      orderBy: [{ active: "desc" }, { dayOfMonth: "asc" }],
    })
  );
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const data = createSchema.parse(await req.json());
    const fromAccount = data.fromAccount.trim();
    const toAccount = data.toAccount.trim();

    if (data.transferType === "internal" && fromAccount === toAccount) {
      return NextResponse.json(
        { error: "Akun asal dan akun tujuan tidak boleh sama." },
        { status: 400 }
      );
    }

    const defaultCategory =
      data.transferType === "internal" ? "Top Up & Tabungan" : "Tagihan";
    const category = data.category?.trim() || defaultCategory;

    const { periodKey, year, month, day } = getCurrentWibPeriod();
    const lastDayOfCurrentMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const effectiveDay = Math.min(Math.max(1, data.dayOfMonth), lastDayOfCurrentMonth);
    const shouldSkipThisMonth =
      data.active && day >= effectiveDay && data.runThisMonth !== true;

    const created = await db.schedule.create({
      data: {
        userId: user.id,
        name: data.name.trim(),
        fromAccount,
        toAccount,
        amount: data.amount,
        dayOfMonth: data.dayOfMonth,
        transferType: data.transferType,
        category,
        active: data.active,
        lastRunPeriod: shouldSkipThisMonth ? periodKey : null,
      },
    });

    if (data.active && data.runThisMonth === true) {
      const ran = await executeAutoTransferNow(user.id, created.id);
      if (ran) {
        await notifyWhatsappAutoTransferExecuted([ran]).catch((err) =>
          console.error("[Schedules POST] WA notify error:", err)
        );
        const refreshed = await db.schedule.findUnique({ where: { id: created.id } });
        return NextResponse.json(refreshed || created);
      }
    }

    return NextResponse.json(created);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof z.ZodError ? error.issues[0]?.message || "Invalid request" : "Invalid request" },
      { status: 400 }
    );
  }
}

export async function PATCH(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const data = patchSchema.parse(await req.json());
    const existing = await db.schedule.findUnique({ where: { id: data.id } });
    if (!existing || existing.userId !== user.id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (data.runNow === true) {
      const ran = await executeAutoTransferNow(user.id, data.id);
      if (ran) {
        await notifyWhatsappAutoTransferExecuted([ran]).catch((err) =>
          console.error("[Schedules PATCH runNow] WA notify error:", err)
        );
      }
      const updated = await db.schedule.findUnique({ where: { id: data.id } });
      return NextResponse.json({ schedule: updated, executed: Boolean(ran) });
    }

    const nextType = data.transferType ?? existing.transferType;
    const nextFrom = (data.fromAccount ?? existing.fromAccount).trim();
    const nextTo = (data.toAccount ?? existing.toAccount).trim();

    if (nextType === "internal" && nextFrom === nextTo) {
      return NextResponse.json(
        { error: "Akun asal dan akun tujuan tidak boleh sama." },
        { status: 400 }
      );
    }

    const updated = await db.schedule.update({
      where: { id: data.id },
      data: {
        ...(data.name !== undefined ? { name: data.name.trim() } : {}),
        ...(data.fromAccount !== undefined ? { fromAccount: nextFrom } : {}),
        ...(data.toAccount !== undefined ? { toAccount: nextTo } : {}),
        ...(data.amount !== undefined ? { amount: data.amount } : {}),
        ...(data.dayOfMonth !== undefined ? { dayOfMonth: data.dayOfMonth } : {}),
        ...(data.transferType !== undefined ? { transferType: data.transferType } : {}),
        ...(data.category !== undefined ? { category: data.category.trim() } : {}),
        ...(data.active !== undefined ? { active: data.active } : {}),
      },
    });

    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof z.ZodError ? error.issues[0]?.message || "Invalid request" : "Invalid request" },
      { status: 400 }
    );
  }
}

export { PATCH as PUT };

export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(new URL(req.url).searchParams.get("id"));
  const item = await db.schedule.findUnique({ where: { id } });
  if (!item || item.userId !== user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await db.schedule.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
