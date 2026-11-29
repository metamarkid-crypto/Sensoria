"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { RevenuePoint, DailyActivePoint } from "@/lib/analytics";

const AXIS = { stroke: "#8D95A3", fontSize: 11 };
const TOOLTIP_STYLE = {
  backgroundColor: "#FFFFFF",
  border: "1px solid #EFE9E3",
  borderRadius: 14,
  boxShadow: "0 12px 32px rgba(31, 36, 48, 0.12)",
  color: "#1E2230",
  fontSize: 12,
};

export function RevenueChart({ data }: { data: RevenuePoint[] }) {
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7C5AE8" stopOpacity={0.35} />
              <stop offset="100%" stopColor="#7C5AE8" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#EFE9E3" />
          <XAxis dataKey="monthKey" tick={AXIS} tickLine={false} />
          <YAxis tick={AXIS} tickLine={false} width={72} tickFormatter={(v) => `Rp${v / 1000}k`} />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            formatter={(value: number, name: string) =>
              name === "revenue"
                ? [`Rp${value.toLocaleString("id-ID")}`, "Revenue"]
                : [`Rp${value.toLocaleString("id-ID")}`, "Royalty (10%)"]
            }
          />
          <Area
            type="monotone"
            dataKey="revenue"
            stroke="#7C5AE8"
            strokeWidth={2.4}
            fill="url(#rev)"
          />
          <Area
            type="monotone"
            dataKey="royalty"
            stroke="#23A55A"
            strokeWidth={1.8}
            fillOpacity={0}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ActiveDevicesChart({ data }: { data: DailyActivePoint[] }) {
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#EFE9E3" />
          <XAxis
            dataKey="date"
            tick={AXIS}
            tickLine={false}
            tickFormatter={(v: string) => v.slice(5)}
          />
          <YAxis tick={AXIS} tickLine={false} width={32} allowDecimals={false} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Bar dataKey="devices" fill="#7C5AE8" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
