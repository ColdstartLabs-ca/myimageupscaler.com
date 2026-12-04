import type { ISubscription, IUserProfile } from './stripe.types';

export interface ICurrentUserResponse {
  userId: string;
  profile: IUserProfile | null;
  subscription: ISubscription | null;
}
