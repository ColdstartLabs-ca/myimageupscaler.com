export {
  ApiClient,
  AuthenticatedApiClient,
  ApiResponse,
  type IApiResponse,
  type IApiErrorResponse,
  type IApiSuccessResponse,
  type IApiRequestOptions,
} from './api-client';
export { WebhookClient, type IWebhookClientOptions } from './webhook-client';

// Auth helpers for E2E tests
export {
  createTestUser,
  setupAuthenticatedState,
  setupAuthenticatedStateWithMocks,
  createUserWithCredits,
  createAdminUser,
  getTestHeaders,
  type ITestUserData,
} from './auth-helpers';

// Account API mocking helpers for E2E tests
export { mockCurrentUser, mockCreditHistory, mockStripeSubscriptionEndpoints } from './api-mocks';

// Test image generation for API tests
export { createCanvas } from './test-image-generator';

export {
  StripeWebhookMockFactory,
  type IStripeEventMock,
  type IWebhookTestOptions,
} from './stripe-webhook-mocks';
export { CheckoutMock } from './checkout-mock';
export { test as authTest, expect } from './auth';
