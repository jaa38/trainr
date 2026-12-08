import { orchestrateFitnessSync } from '../fitness-sync-orchestrator';

describe('orchestrateFitnessSync', () => {
  it('reports completed when both operations succeed', async () => {
    const workouts = jest.fn().mockResolvedValue({ importedCount: 3 });
    const steps = jest.fn().mockResolvedValue({ savedCount: 7 });

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: workouts,
        skippedReason: 'Workout permission unavailable',
      },
      steps: {
        enabled: true,
        run: steps,
        skippedReason: 'Steps permission unavailable',
      },
    });

    expect(result).toEqual({
      status: 'completed',
      workouts: {
        status: 'success',
        data: { importedCount: 3 },
      },
      steps: {
        status: 'success',
        data: { savedCount: 7 },
      },
    });
    expect(workouts).toHaveBeenCalledTimes(1);
    expect(steps).toHaveBeenCalledTimes(1);
  });

  it('retains workout success when step synchronisation fails', async () => {
    const stepError = new Error('Step persistence failed');

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: jest.fn().mockResolvedValue({ importedCount: 2 }),
        skippedReason: 'Workout permission unavailable',
      },
      steps: {
        enabled: true,
        run: jest.fn().mockRejectedValue(stepError),
        skippedReason: 'Steps permission unavailable',
      },
    });

    expect(result.status).toBe('partial');
    expect(result.workouts).toEqual({
      status: 'success',
      data: { importedCount: 2 },
    });
    expect(result.steps).toEqual({
      status: 'failed',
      error: stepError,
    });
  });

  it('retains step success when workout synchronisation fails', async () => {
    const workoutError = new Error('Workout sync failed');

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: jest.fn().mockRejectedValue(workoutError),
        skippedReason: 'Workout permission unavailable',
      },
      steps: {
        enabled: true,
        run: jest.fn().mockResolvedValue({ savedCount: 5 }),
        skippedReason: 'Steps permission unavailable',
      },
    });

    expect(result.status).toBe('partial');
    expect(result.workouts).toEqual({
      status: 'failed',
      error: workoutError,
    });
    expect(result.steps).toEqual({
      status: 'success',
      data: { savedCount: 5 },
    });
  });

  it('reports failed when both operations fail', async () => {
    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: jest.fn().mockRejectedValue(new Error('Workout failed')),
        skippedReason: 'Workout permission unavailable',
      },
      steps: {
        enabled: true,
        run: jest.fn().mockRejectedValue(new Error('Steps failed')),
        skippedReason: 'Steps permission unavailable',
      },
    });

    expect(result.status).toBe('failed');
    expect(result.workouts.status).toBe('failed');
    expect(result.steps.status).toBe('failed');
  });

  it('skips workouts when workout permission is unavailable', async () => {
    const workoutRun = jest.fn();
    const stepRun = jest.fn().mockResolvedValue({ savedCount: 4 });

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: false,
        run: workoutRun,
        skippedReason: 'Exercise sessions permission not granted',
      },
      steps: {
        enabled: true,
        run: stepRun,
        skippedReason: 'Steps permission not granted',
      },
    });

    expect(result.status).toBe('partial');
    expect(result.workouts).toEqual({
      status: 'skipped',
      reason: 'Exercise sessions permission not granted',
    });
    expect(result.steps.status).toBe('success');
    expect(workoutRun).not.toHaveBeenCalled();
    expect(stepRun).toHaveBeenCalledTimes(1);
  });

  it('skips steps when steps permission is unavailable', async () => {
    const workoutRun = jest.fn().mockResolvedValue({ importedCount: 1 });
    const stepRun = jest.fn();

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: workoutRun,
        skippedReason: 'Exercise sessions permission not granted',
      },
      steps: {
        enabled: false,
        run: stepRun,
        skippedReason: 'Steps permission not granted',
      },
    });

    expect(result.status).toBe('partial');
    expect(result.workouts.status).toBe('success');
    expect(result.steps).toEqual({
      status: 'skipped',
      reason: 'Steps permission not granted',
    });
    expect(workoutRun).toHaveBeenCalledTimes(1);
    expect(stepRun).not.toHaveBeenCalled();
  });

  it('reports failed when neither operation is permitted', async () => {
    const workoutRun = jest.fn();
    const stepRun = jest.fn();

    const result = await orchestrateFitnessSync({
      workouts: {
        enabled: false,
        run: workoutRun,
        skippedReason: 'Exercise sessions permission not granted',
      },
      steps: {
        enabled: false,
        run: stepRun,
        skippedReason: 'Steps permission not granted',
      },
    });

    expect(result.status).toBe('failed');
    expect(result.workouts.status).toBe('skipped');
    expect(result.steps.status).toBe('skipped');
    expect(workoutRun).not.toHaveBeenCalled();
    expect(stepRun).not.toHaveBeenCalled();
  });

  it('runs both operations independently when one rejects', async () => {
    const workouts = jest.fn().mockRejectedValue(new Error('Workout failed'));
    const steps = jest.fn().mockResolvedValue({ savedCount: 3 });

    await orchestrateFitnessSync({
      workouts: {
        enabled: true,
        run: workouts,
        skippedReason: 'Workout permission unavailable',
      },
      steps: {
        enabled: true,
        run: steps,
        skippedReason: 'Steps permission unavailable',
      },
    });

    expect(workouts).toHaveBeenCalledTimes(1);
    expect(steps).toHaveBeenCalledTimes(1);
  });
});
