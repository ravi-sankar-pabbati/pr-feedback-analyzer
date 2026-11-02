"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatHours } from "@/lib/utils";

// Colors follow the mockups: blue = human, orange = AI/bot.
export const HUMAN = "#2f7bd8";
export const BOT = "#ee6a38";
const GRID = "#e4e2da";
const AXIS = { fontSize: 12, fill: "#6b6860" };

function Frame({ height, children }: { height: number; children: React.ReactElement }) {
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

/** Horizontal stacked bars (human vs AI/bot) for rows of `{ label, human, bot }`. */
export function HumanBotBars({ data, labelWidth = 150 }: { data: { label: string; human: number; bot: number }[]; labelWidth?: number }) {
  return (
    <Frame height={Math.max(160, data.length * 40 + 50)}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
        <CartesianGrid horizontal={false} stroke={GRID} />
        <XAxis type="number" tick={AXIS} allowDecimals={false} />
        <YAxis type="category" dataKey="label" width={labelWidth} tick={AXIS} interval={0} />
        <Tooltip cursor={{ fill: "#f5f4f0" }} />
        <Legend verticalAlign="top" align="right" iconType="square" wrapperStyle={{ fontSize: 12 }} />
        <Bar isAnimationActive={false} dataKey="human" name="Human" stackId="a" fill={HUMAN} />
        <Bar isAnimationActive={false} dataKey="bot" name="AI or bot" stackId="a" fill={BOT} radius={[0, 4, 4, 0]} />
      </BarChart>
    </Frame>
  );
}

/** Comments over time, stacked human vs bot. */
export function TrendChart({ data }: { data: { period: string; human: number; bot: number }[] }) {
  return (
    <Frame height={240}>
      <BarChart data={data} margin={{ left: -12, right: 8, top: 4, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="period" tick={AXIS} tickFormatter={(v: string) => v.slice(5)} minTickGap={16} />
        <YAxis tick={AXIS} allowDecimals={false} />
        <Tooltip cursor={{ fill: "#f5f4f0" }} />
        <Legend verticalAlign="top" align="right" iconType="square" wrapperStyle={{ fontSize: 12 }} />
        <Bar isAnimationActive={false} dataKey="human" name="Human" stackId="a" fill={HUMAN} />
        <Bar isAnimationActive={false} dataKey="bot" name="AI or bot" stackId="a" fill={BOT} />
      </BarChart>
    </Frame>
  );
}

/** Single-series vertical bars, e.g. duration histograms and review-round counts. */
export function CountBars({ data, color = HUMAN, name = "PRs" }: { data: { label: string; count: number }[]; color?: string; name?: string }) {
  return (
    <Frame height={220}>
      <BarChart data={data} margin={{ left: -12, right: 8, top: 8, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="label" tick={AXIS} interval={0} />
        <YAxis tick={AXIS} allowDecimals={false} />
        <Tooltip cursor={{ fill: "#f5f4f0" }} />
        <Bar isAnimationActive={false} dataKey="count" name={name} fill={color} radius={[4, 4, 0, 0]} />
      </BarChart>
    </Frame>
  );
}

/** Single-series horizontal bars (e.g. most active AI reviewers). */
export function RankBars({ data, color = BOT, name = "Comments", labelWidth = 150 }: { data: { label: string; value: number }[]; color?: string; name?: string; labelWidth?: number }) {
  return (
    <Frame height={Math.max(140, data.length * 34 + 30)}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
        <CartesianGrid horizontal={false} stroke={GRID} />
        <XAxis type="number" tick={AXIS} allowDecimals={false} />
        <YAxis type="category" dataKey="label" width={labelWidth} tick={AXIS} interval={0} />
        <Tooltip cursor={{ fill: "#f5f4f0" }} />
        <Bar isAnimationActive={false} dataKey="value" name={name} fill={color} radius={[0, 4, 4, 0]} />
      </BarChart>
    </Frame>
  );
}

/** Median close / first-review hours per PR size bucket. */
export function SizeChart({ data }: { data: { label: string; prs: number; close: number | null; review: number | null }[] }) {
  return (
    <Frame height={260}>
      <BarChart data={data} margin={{ left: -4, right: 8, top: 8, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="label" tick={AXIS} interval={0} />
        <YAxis tick={AXIS} tickFormatter={(v: number) => formatHours(v)} />
        <Tooltip formatter={(v) => (typeof v === "number" ? formatHours(v) : String(v))} cursor={{ fill: "#f5f4f0" }} />
        <Legend verticalAlign="top" align="right" iconType="square" wrapperStyle={{ fontSize: 12 }} />
        <Bar isAnimationActive={false} dataKey="review" name="Median time to first review" fill={HUMAN} radius={[4, 4, 0, 0]} />
        <Bar isAnimationActive={false} dataKey="close" name="Median time to merge" fill="#14130f" radius={[4, 4, 0, 0]} />
      </BarChart>
    </Frame>
  );
}
