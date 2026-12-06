import type { ISubscription, IUserProfile } from './stripe.types';

export interface ICurrentUserResponse {
  userId: string;
  email?: string;
  canChangePassword?: boolean;
  profile: IUserProfile | null;
  subscription: ISubscription | null;
}
