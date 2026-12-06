'use client';

// Small recharts adapters that accept the Chart.js-style `{ labels, datasets }`
// data shape, so dashboards could drop chart.js + react-chartjs-2 (a second
// charting library in the bundle) without rewriting their data preparation.

import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';

type Dataset = {
  label?: string;
  data: number[];
  borderColor?: string | string[];
  backgroundColor?: string | string[];
};
export type SimpleChartData = { labels: string[]; datasets: Dataset[] };

const FALLBACK_COLORS = ['#3b82f6', '#10b981', '#fbbf24', '#ef4444', '#8b5cf6', '#0891b2'];
const colorAt = (value: string | string[] | undefined, index: number) =>
  (Array.isArray(value) ? value[index % value.length] : value) || FALLBACK_COLORS[index % FALLBACK_COLORS.length];

// Rows of { label, s0, s1, ... } - one key per dataset.
const toRows = (data: SimpleChartData) =>
  data.labels.map((label, i) => {
    const row: Record<string, string | number> = { label };
    data.datasets.forEach((dataset, d) => { row[`s${d}`] = Number(dataset.data[i] ?? 0); });
    return row;
  });

export function SimpleLineChart({ data }: { data: SimpleChartData }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={toRows(data)}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="label" tick={{ fontSize: 12 }} />
        <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
        <Tooltip />
        <Legend verticalAlign="top" />
        {data.datasets.map((dataset, d) => (
          <Line key={d} type="monotone" dataKey={`s${d}`} name={dataset.label}
            stroke={colorAt(dataset.borderColor, d)} strokeWidth={2} dot={{ r: 3 }} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function SimpleBarChart({ data }: { data: SimpleChartData }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={toRows(data)}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="label" tick={{ fontSize: 12 }} />
        <YAxis tick={{ fontSize: 12 }} />
        <Tooltip />
        <Legend verticalAlign="top" />
        {data.datasets.map((dataset, d) => (
          <Bar key={d} dataKey={`s${d}`} name={dataset.label}
            fill={colorAt(dataset.backgroundColor, d)} stroke={colorAt(dataset.borderColor, d)} radius={[4, 4, 0, 0]} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Pie of the first dataset; `doughnut` adds a hole. */
export function SimplePieChart({ data, doughnut = false }: { data: SimpleChartData; doughnut?: boolean }) {
  const dataset = data.datasets[0] || { data: [] };
  const rows = data.labels.map((label, i) => ({ name: label, value: Number(dataset.data[i] ?? 0) }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie data={rows} dataKey="value" nameKey="name" innerRadius={doughnut ? '55%' : 0} outerRadius="85%" paddingAngle={1}>
          {rows.map((_, i) => <Cell key={i} fill={colorAt(dataset.backgroundColor, i)} />)}
        </Pie>
        <Tooltip />
        <Legend layout="vertical" align="right" verticalAlign="middle" />
      </PieChart>
    </ResponsiveContainer>
  );
}
