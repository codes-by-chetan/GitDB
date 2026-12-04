import { Schema } from '@gitdb/client';

export const USER_COLLECTION = 'app_users';

export const userSchema = new Schema(
  {
    name: { type: String, required: true, minLength: 2, maxLength: 80 },
    email: { type: String, required: true, minLength: 5, maxLength: 160 },
    role: { type: String, enum: ['member', 'admin'], default: 'member' },
    status: { type: String, enum: ['active', 'suspended'], default: 'active' },
    bio: { type: String, maxLength: 280, default: '' },
    passwordHash: { type: String, required: true, minLength: 20, maxLength: 300 },
    activeTokenIds: [String],
    lastLoginAt: { type: String, maxLength: 64 },
  },
  {
    strict: 'strip',
    timestamps: true,
  }
);

export interface UserDocument extends Record<string, unknown> {
  name: string;
  email: string;
  role: 'member' | 'admin';
  status: 'active' | 'suspended';
  bio: string;
  passwordHash: string;
  activeTokenIds?: string[] | undefined;
  lastLoginAt?: string | undefined;
}
