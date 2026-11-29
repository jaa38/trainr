import { describe, expect, it } from '@jest/globals';
import type { FitnessProgress } from '@/services/fitness-progress';
import {
  convertMeasurementUnit,
  getFitnessProgressChartRecords,
} from '../fitness-progress-chart';

const DAY = 24 * 60 * 60 * 1000;
const REFERENCE_TIME = Date.parse('2026-11-28T12:00:00.000Z');

function createRecord(
  id: string,
  recordedAt: string,
  value: number,
  unit: FitnessProgress['unit'] = 'kg',
): FitnessProgress {
  return {
    id,
    user_id: 'user-1',
    metric_type: 'body_weight',
    value,
    unit,
    recorded_at: recordedAt,
    notes: null,
    created_at: recordedAt,
  };
}

describe('convertMeasurementUnit', () => {
  it('converts kilograms to pounds', () => {
    expect(convertMeasurementUnit(100, 'kg', 'lb')).toBeCloseTo(220.46226218);
  });

  it('converts pounds to kilograms', () => {
    expect(convertMeasurementUnit(220.46226218, 'lb', 'kg')).toBeCloseTo(100);
  });

  it('converts centimetres to inches', () => {
    expect(convertMeasurementUnit(2.54, 'cm', 'in')).toBe(1);
  });

  it('converts inches to centimetres', () => {
    expect(convertMeasurementUnit(1, 'in', 'cm')).toBe(2.54);
  });

  it('returns the original value when units match', () => {
    expect(convertMeasurementUnit(75, 'kg', 'kg')).toBe(75);
  });

  it('leaves incompatible units unchanged', () => {
    expect(convertMeasurementUnit(20, 'kg', 'cm')).toBe(20);
  });
});

describe('getFitnessProgressChartRecords', () => {
  const records = [
    createRecord('record-30', new Date(REFERENCE_TIME - 30 * DAY).toISOString(), 80),
    createRecord('record-6', new Date(REFERENCE_TIME - 6 * DAY).toISOString(), 79),
    createRecord('record-2', new Date(REFERENCE_TIME - 2 * DAY).toISOString(), 78),
    createRecord('record-1', new Date(REFERENCE_TIME - DAY).toISOString(), 77),
  ];

  it('filters records to the last 7 days', () => {
    const result = getFitnessProgressChartRecords(records, '7d', 'kg', REFERENCE_TIME);

    expect(result.map((record) => record.id)).toEqual([
      'record-6',
      'record-2',
      'record-1',
    ]);
  });

  it('filters records to the last 30 days', () => {
    const result = getFitnessProgressChartRecords(records, '30d', 'kg', REFERENCE_TIME);

    expect(result.map((record) => record.id)).toEqual([
      'record-30',
      'record-6',
      'record-2',
      'record-1',
    ]);
  });

  it('filters records to the last 90 days', () => {
    const olderRecord = createRecord(
      'record-100',
      new Date(REFERENCE_TIME - 100 * DAY).toISOString(),
      85,
    );

    const result = getFitnessProgressChartRecords(
      [...records, olderRecord],
      '90d',
      'kg',
      REFERENCE_TIME,
    );

    expect(result.map((record) => record.id)).not.toContain('record-100');
    expect(result).toHaveLength(4);
  });

  it('retains the complete history in the all-time period', () => {
    const olderRecords = Array.from({ length: 35 }, (_, index) =>
      createRecord(
        `older-${index}`,
        new Date(REFERENCE_TIME - (index + 40) * DAY).toISOString(),
        90 + index,
      ),
    );

    const result = getFitnessProgressChartRecords(
      [...records, ...olderRecords],
      'all',
      'kg',
      REFERENCE_TIME,
    );

    expect(result).toHaveLength(39);
  });

  it('sorts records from oldest to newest', () => {
    const unsortedRecords = [records[3], records[0], records[2], records[1]];

    const result = getFitnessProgressChartRecords(
      unsortedRecords,
      'all',
      'kg',
      REFERENCE_TIME,
    );

    expect(result.map((record) => record.id)).toEqual([
      'record-30',
      'record-6',
      'record-2',
      'record-1',
    ]);
  });

  it('converts records into the selected display unit', () => {
    const mixedUnits = [
      createRecord('kg-record', '2026-11-26T12:00:00.000Z', 100, 'kg'),
      createRecord('lb-record', '2026-11-27T12:00:00.000Z', 220.46226218, 'lb'),
    ];

    const result = getFitnessProgressChartRecords(
      mixedUnits,
      'all',
      'kg',
      REFERENCE_TIME,
    );

    expect(result[0].value).toBe(100);
    expect(result[1].value).toBeCloseTo(100);
    expect(result.every((record) => record.unit === 'lb' || record.unit === 'kg')).toBe(
      true,
    );
  });

  it('converts the Trainer QA mixed-unit weight history into the latest unit', () => {
    const mixedUnits = [
      createRecord('qa-lb-record', '2026-11-22T12:00:00.000Z', 190, 'lb'),
      createRecord('qa-kg-record-1', '2026-11-28T12:00:00.000Z', 86, 'kg'),
      createRecord('qa-kg-record-2', '2026-11-29T12:00:00.000Z', 76, 'kg'),
    ];

    const originalValues = mixedUnits.map(({ value, unit }) => ({ value, unit }));

    const result = getFitnessProgressChartRecords(
      mixedUnits,
      'all',
      'kg',
      Date.parse('2026-11-29T12:00:00.000Z'),
    );

    expect(result.map((record) => record.id)).toEqual([
      'qa-lb-record',
      'qa-kg-record-1',
      'qa-kg-record-2',
    ]);
    expect(result[0].value).toBeCloseTo(86.1826, 3);
    expect(result[1].value).toBe(86);
    expect(result[2].value).toBe(76);
    expect(mixedUnits.map(({ value, unit }) => ({ value, unit }))).toEqual(
      originalValues,
    );
  });

  it('preserves values when no display unit is provided', () => {
    const result = getFitnessProgressChartRecords(
      [createRecord('weight', '2026-11-27T12:00:00.000Z', 100, 'kg')],
      'all',
      null,
      REFERENCE_TIME,
    );

    expect(result[0].value).toBe(100);
    expect(result[0].unit).toBe('kg');
  });

  it('does not mutate the original records array', () => {
    const original = [records[3], records[0], records[2], records[1]];
    const originalIds = original.map((record) => record.id);

    getFitnessProgressChartRecords(original, 'all', 'kg', REFERENCE_TIME);

    expect(original.map((record) => record.id)).toEqual(originalIds);
  });

  it('retains percentage measurements without conversion', () => {
    const bodyFatRecord: FitnessProgress = {
      ...createRecord('body-fat', '2026-11-27T12:00:00.000Z', 18, '%'),
      metric_type: 'body_fat',
    };

    const result = getFitnessProgressChartRecords(
      [bodyFatRecord],
      'all',
      '%',
      REFERENCE_TIME,
    );

    expect(result[0].value).toBe(18);
    expect(result[0].unit).toBe('%');
  });

  it('includes a record exactly on the period cutoff', () => {
    const cutoffRecord = createRecord(
      'cutoff',
      new Date(REFERENCE_TIME - 7 * DAY).toISOString(),
      80,
    );

    const result = getFitnessProgressChartRecords(
      [cutoffRecord],
      '7d',
      'kg',
      REFERENCE_TIME,
    );

    expect(result).toHaveLength(1);
  });

  it('excludes records with invalid dates from date-filtered periods', () => {
    const invalidRecord = createRecord('invalid-date', 'not-a-date', 90);
    const validRecord = createRecord('valid-date', '2026-11-27T12:00:00.000Z', 80);

    const result = getFitnessProgressChartRecords(
      [invalidRecord, validRecord],
      '7d',
      'kg',
      REFERENCE_TIME,
    );

    expect(result.map((record) => record.id)).toEqual(['valid-date']);
  });

  it('converts circumference records into the selected display unit', () => {
    const mixedUnits = [
      {
        ...createRecord('cm-record', '2026-11-26T12:00:00.000Z', 2.54, 'cm'),
        metric_type: 'waist' as const,
      },
      {
        ...createRecord('in-record', '2026-11-27T12:00:00.000Z', 1, 'in'),
        metric_type: 'waist' as const,
      },
    ];

    const result = getFitnessProgressChartRecords(
      mixedUnits,
      'all',
      'in',
      REFERENCE_TIME,
    );

    expect(result[0].value).toBe(1);
    expect(result[1].value).toBe(1);
    expect(result.map((record) => record.unit)).toEqual(['cm', 'in']);
  });

  it('does not mutate original record values or units during conversion', () => {
    const original = [
      createRecord('kg-record', '2026-11-26T12:00:00.000Z', 100, 'kg'),
      createRecord('lb-record', '2026-11-27T12:00:00.000Z', 220.46226218, 'lb'),
    ];
    const originalSnapshot = original.map((record) => ({
      id: record.id,
      value: record.value,
      unit: record.unit,
    }));

    getFitnessProgressChartRecords(original, 'all', 'kg', REFERENCE_TIME);

    expect(
      original.map((record) => ({
        id: record.id,
        value: record.value,
        unit: record.unit,
      })),
    ).toEqual(originalSnapshot);
  });
});
