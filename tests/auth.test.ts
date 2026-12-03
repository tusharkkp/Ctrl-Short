import { afterEach, describe, expect, it, vi } from 'vitest';

const originalLambdaName = process.env.AWS_LAMBDA_FUNCTION_NAME;
const originalUserPoolId = process.env.COGNITO_USER_POOL_ID;
const originalClientId = process.env.COGNITO_CLIENT_ID;

afterEach(() => {
  vi.resetModules();
  if (originalLambdaName === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  else process.env.AWS_LAMBDA_FUNCTION_NAME = originalLambdaName;
  if (originalUserPoolId === undefined) delete process.env.COGNITO_USER_POOL_ID;
  else process.env.COGNITO_USER_POOL_ID = originalUserPoolId;
  if (originalClientId === undefined) delete process.env.COGNITO_CLIENT_ID;
  else process.env.COGNITO_CLIENT_ID = originalClientId;
});

describe('authentication environment boundaries', () => {
  it('accepts developer tokens only for the local in-memory runtime', async () => {
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    delete process.env.COGNITO_USER_POOL_ID;
    delete process.env.COGNITO_CLIENT_ID;
    vi.resetModules();

    const { authenticateRequest } = await import('../backend/lib/auth');

    await expect(authenticateRequest('Bearer dev-token-dev@example.com')).resolves.toMatchObject({
      userId: 'usr_dev_example_com',
      email: 'dev@example.com',
    });
  });

  it('rejects developer tokens when executing as a Lambda', async () => {
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'CtrlShort-ApiHandler';
    delete process.env.COGNITO_USER_POOL_ID;
    delete process.env.COGNITO_CLIENT_ID;
    vi.resetModules();

    const { authenticateRequest } = await import('../backend/lib/auth');

    await expect(authenticateRequest('Bearer dev-token-attacker@example.com')).resolves.toBeNull();
  });
});
