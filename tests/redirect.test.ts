import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUrlByShortCode: vi.fn(),
  queueClickEvent: vi.fn(),
}));

vi.mock('../backend/lib/dynamodb', () => ({
  getUrlByShortCode: mocks.getUrlByShortCode,
}));

vi.mock('../backend/lib/sqs', () => ({
  queueClickEvent: mocks.queueClickEvent,
}));

import { handler } from '../backend/handlers/redirect';

afterEach(() => {
  vi.restoreAllMocks();
  mocks.getUrlByShortCode.mockReset();
  mocks.queueClickEvent.mockReset();
});

describe('redirect expiration', () => {
  it('returns 410 at the exact expiration second', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    mocks.getUrlByShortCode.mockResolvedValue({
      shortCode: 'expires-now',
      originalUrl: 'https://example.com',
      isActive: true,
      expiresAt: 1_700_000_000,
    });

    const response = await handler({
      pathParameters: { shortCode: 'expires-now' },
    });

    expect(response.statusCode).toBe(410);
    expect(mocks.queueClickEvent).not.toHaveBeenCalled();
  });
});
