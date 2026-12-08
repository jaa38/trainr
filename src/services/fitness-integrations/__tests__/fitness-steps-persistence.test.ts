import { supabase } from '@/lib/supabase';
import { persistImportedFitnessSteps } from '../fitness-steps-persistence';
import type { ImportedFitnessStepTotal } from '../types';

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: jest.fn(),
  },
}));

const mockRpc = supabase.rpc as jest.Mock;

const steps: ImportedFitnessStepTotal[] = [
  {
    metricType: 'steps',
    date: '2026-12-06',
    value: 5000,
    unit: 'count',
    source: [
      {
        name: 'Health Connect Toolbox',
        packageName: 'androidx.health.connect.client.devtool',
      },
      {
        name: 'Google Fit',
        packageName: 'com.google.android.apps.fitness',
      },
    ],
  },
];

describe('persistImportedFitnessSteps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(['apple_health', 'health_connect'] as const)(
    'persists daily steps for %s',
    async (provider) => {
      mockRpc.mockResolvedValue({
        data: 1,
        error: null,
      });

      await expect(
        persistImportedFitnessSteps(provider, steps),
      ).resolves.toBe(1);

      expect(mockRpc).toHaveBeenCalledWith(
        'persist_imported_fitness_steps',
        {
          p_provider: provider,
          p_steps: [
            {
              date: '2026-12-06',
              value: 5000,
              unit: 'count',
              source: steps[0].source,
            },
          ],
        },
      );
    },
  );

  it('preserves local calendar dates without timezone conversion', async () => {
    mockRpc.mockResolvedValue({
      data: 1,
      error: null,
    });

    await persistImportedFitnessSteps('apple_health', steps);

    const payload = mockRpc.mock.calls[0][1].p_steps;

    expect(payload[0].date).toBe('2026-12-06');
  });

  it('supports an empty batch', async () => {
    mockRpc.mockResolvedValue({
      data: 0,
      error: null,
    });

    await expect(
      persistImportedFitnessSteps('health_connect', []),
    ).resolves.toBe(0);

    expect(mockRpc).toHaveBeenCalledWith(
      'persist_imported_fitness_steps',
      {
        p_provider: 'health_connect',
        p_steps: [],
      },
    );
  });

  it('throws when the persistence RPC returns an error', async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        message: 'Integration is disconnected.',
      },
    });

    await expect(
      persistImportedFitnessSteps('apple_health', steps),
    ).rejects.toThrow('Integration is disconnected.');
  });

  it('rejects a non-integer server response', async () => {
    mockRpc.mockResolvedValue({
      data: 1.5,
      error: null,
    });

    await expect(
      persistImportedFitnessSteps('health_connect', steps),
    ).rejects.toThrow(
      'The server returned an invalid daily step persistence result.',
    );
  });

  it('rejects a negative server response', async () => {
    mockRpc.mockResolvedValue({
      data: -1,
      error: null,
    });

    await expect(
      persistImportedFitnessSteps('health_connect', steps),
    ).rejects.toThrow(
      'The server returned an invalid daily step persistence result.',
    );
  });
});
