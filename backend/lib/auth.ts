/**
 * Purpose:
 * Provides Cognito JWT verification and claims extraction for API Gateway
 * and Lambda handlers, with local development bypass support.
 */

import {
  CognitoIdentityProviderClient,
  ConfirmSignUpCommand,
  InitiateAuthCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

export interface AuthenticatedUser {
  userId: string; // Cognito 'sub'
  email: string;
  username?: string;
}

const USER_POOL_ID = process.env.COGNITO_USER_POOL_ID || '';
const CLIENT_ID = process.env.COGNITO_CLIENT_ID || '';
const hasCognitoConfiguration = Boolean(USER_POOL_ID && CLIENT_ID);

/**
 * Developer tokens are intentionally supported for the in-memory local server,
 * but must never be accepted by a deployed Lambda. Checking the Lambda runtime
 * as well as the Cognito configuration prevents a production environment with
 * an incomplete configuration from silently becoming an unauthenticated API.
 */
export function isLocalDevelopment(): boolean {
  return !process.env.AWS_LAMBDA_FUNCTION_NAME && !hasCognitoConfiguration;
}

let verifier: ReturnType<typeof CognitoJwtVerifier.create> | null = null;

if (hasCognitoConfiguration) {
  try {
    verifier = CognitoJwtVerifier.create({
      userPoolId: USER_POOL_ID,
      tokenUse: 'id', // or 'access'
      clientId: CLIENT_ID,
    });
  } catch (err) {
    console.warn('[Auth] Could not initialize CognitoJwtVerifier:', err);
  }
}

const cognitoClient = hasCognitoConfiguration
  ? new CognitoIdentityProviderClient({ region: process.env.AWS_REGION })
  : null;

export class AuthServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function requireCognitoClient(): CognitoIdentityProviderClient {
  if (!cognitoClient) {
    throw new AuthServiceError(
      503,
      'AUTH_UNAVAILABLE',
      'Authentication is not configured for this environment.'
    );
  }
  return cognitoClient;
}

function toAuthServiceError(error: unknown): AuthServiceError {
  const name = (error as { name?: string }).name;
  switch (name) {
    case 'UsernameExistsException':
      return new AuthServiceError(409, 'USER_EXISTS', 'An account with this email already exists.');
    case 'UserNotConfirmedException':
      return new AuthServiceError(403, 'ACCOUNT_CONFIRMATION_REQUIRED', 'Confirm your email address before signing in.');
    case 'CodeMismatchException':
    case 'ExpiredCodeException':
      return new AuthServiceError(400, 'INVALID_CONFIRMATION_CODE', 'The confirmation code is invalid or has expired.');
    case 'NotAuthorizedException':
      return new AuthServiceError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    case 'InvalidPasswordException':
    case 'InvalidParameterException':
      return new AuthServiceError(400, 'BAD_REQUEST', 'The supplied credentials are not valid.');
    default:
      return new AuthServiceError(502, 'AUTH_PROVIDER_ERROR', 'Authentication provider request failed.');
  }
}

function getUserIdFromIdToken(idToken: string): string {
  try {
    const payload = idToken.split('.')[1];
    if (!payload) return '';
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8');
    const claims = JSON.parse(decoded) as { sub?: unknown };
    return typeof claims.sub === 'string' ? claims.sub : '';
  } catch {
    return '';
  }
}

export interface AuthSession {
  token: string;
  user: AuthenticatedUser;
}

export async function signUpWithCognito(email: string, password: string): Promise<{ confirmationRequired: boolean }> {
  try {
    const result = await requireCognitoClient().send(
      new SignUpCommand({
        ClientId: CLIENT_ID,
        Username: email,
        Password: password,
        UserAttributes: [{ Name: 'email', Value: email }],
      })
    );
    return { confirmationRequired: !result.UserConfirmed };
  } catch (error) {
    if (error instanceof AuthServiceError) throw error;
    throw toAuthServiceError(error);
  }
}

export async function confirmCognitoSignUp(email: string, confirmationCode: string): Promise<void> {
  try {
    await requireCognitoClient().send(
      new ConfirmSignUpCommand({
        ClientId: CLIENT_ID,
        Username: email,
        ConfirmationCode: confirmationCode,
      })
    );
  } catch (error) {
    if (error instanceof AuthServiceError) throw error;
    throw toAuthServiceError(error);
  }
}

export async function signInWithCognito(email: string, password: string): Promise<AuthSession> {
  try {
    const result = await requireCognitoClient().send(
      new InitiateAuthCommand({
        ClientId: CLIENT_ID,
        AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: password },
      })
    );
    const token = result.AuthenticationResult?.IdToken;
    if (!token) {
      throw new AuthServiceError(502, 'AUTH_PROVIDER_ERROR', 'Authentication provider did not issue an ID token.');
    }

    return {
      token,
      user: {
        userId: getUserIdFromIdToken(token),
        email,
        username: email,
      },
    };
  } catch (error) {
    if (error instanceof AuthServiceError) throw error;
    throw toAuthServiceError(error);
  }
}

/**
 * Extracts and verifies the authenticated user from an authorization header
 * or API Gateway requestContext.
 */
export async function authenticateRequest(
  authHeader?: string,
  requestContextClaims?: Record<string, unknown>
): Promise<AuthenticatedUser | null> {
  // 1. If API Gateway Cognito authorizer claims are present
  if (requestContextClaims && requestContextClaims.sub) {
    return {
      userId: String(requestContextClaims.sub),
      email: String(requestContextClaims.email || ''),
      username: String(requestContextClaims['cognito:username'] || requestContextClaims.sub),
    };
  }

  if (!authHeader) {
    return null;
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  // 2. Local development mock token support. Never accept these in Lambda.
  if (isLocalDevelopment() && (token.startsWith('mock-user-') || token.startsWith('dev-token-'))) {
    const email = token.replace(/^(mock-user-|dev-token-)/, '');
    return {
      userId: `usr_${email.replace(/[^a-zA-Z0-9]/g, '_')}`,
      email: email.includes('@') ? email : `${email}@ctrlshort.dev`,
      username: email,
    };
  }

  // 3. Verify real Cognito JWT token if configured
  if (verifier) {
    try {
      const payload = await verifier.verify(token);
      return {
        userId: payload.sub,
        email: String(payload.email || ''),
        username: String(payload['cognito:username'] || payload.sub),
      };
    } catch (err) {
      console.error('[Auth] Token verification failed:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  return null;
}
