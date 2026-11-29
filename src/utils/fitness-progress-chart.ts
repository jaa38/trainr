import type { FitnessMetricUnit, FitnessProgress } from '@/services/fitness-progress';

export type FitnessChartPeriod = '7d' | '30d' | '90d' | 'all';

const PERIOD_DAYS: Record<Exclude<FitnessChartPeriod, 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * Converts a measurement into the requested display unit.
 * Supported conversions are limited to compatible measurement units.
 */
export function convertMeasurementUnit(
  value: number,
  from: FitnessMetricUnit,
  to: FitnessMetricUnit,
): number {
  if (from === to) return value;

  if (from === 'kg' && to === 'lb') return value * 2.2046226218;
  if (from === 'lb' && to === 'kg') return value / 2.2046226218;
  if (from === 'cm' && to === 'in') return value / 2.54;
  if (from === 'in' && to === 'cm') return value * 2.54;

  return value;
}

/**
 * Filters, converts and chronologically sorts measurement records for a chart.
 * The 'all' period deliberately retains the complete measurement history.
 */
export function getFitnessProgressChartRecords(
  records: FitnessProgress[],
  period: FitnessChartPeriod,
  displayUnit: FitnessMetricUnit | null,
  referenceTime: number | null,
): FitnessProgress[] {
  const cutoff =
    period === 'all' || referenceTime === null
      ? null
      : referenceTime - PERIOD_DAYS[period] * DAY_IN_MILLISECONDS;

  return [...records]
    .filter((record) => {
      if (cutoff === null) return true;

      const recordedAt = new Date(record.recorded_at).getTime();
      return Number.isFinite(recordedAt) && recordedAt >= cutoff;
    })
    .map((record) => ({
      ...record,
      value:
        displayUnit && record.unit !== displayUnit
          ? convertMeasurementUnit(record.value, record.unit, displayUnit)
          : record.value,
    }))
    .sort(
      (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime(),
    );
}
