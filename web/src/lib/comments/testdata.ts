import type { Resolution, ResolvedThread } from '../../../../src/shared/types';

/** Plain thread fixture builder (no logic beyond defaults). */
export function thread(id: string, over: Partial<Omit<ResolvedThread, 'resolution'>> & { resolution?: Partial<Resolution> } = {}): ResolvedThread {
  const { resolution, ...rest } = over;
  return {
    id,
    path: 'a.go',
    side: 'new',
    anchor: {
      original: { start: 0, end: 0, quote: '', prefix: '', suffix: '', docHash: '' },
      current: { start: 0, end: 0, quote: '', prefix: '', suffix: '', docHash: '' },
    },
    status: 'open',
    createdAt: '2026-11-01T10:00:00.000Z',
    comments: [{ id: `c_${id}`, author: 'alice', body: 'hello', createdAt: '2026-11-01T10:00:00.000Z' }],
    ...rest,
    resolution: {
      state: 'anchored',
      startLine: 1,
      endLine: 1,
      start: 0,
      end: 0,
      nearLine: null,
      text: '',
      originalText: '',
      inDiff: true,
      ...resolution,
    },
  };
}
