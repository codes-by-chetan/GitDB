import { Schema } from '@gitdb/client';

export const USER_COLLECTION = 'app_users';

export const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minLength: 2, maxLength: 80 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      format: 'email',
      unique: true,
      caseInsensitive: true,
      minLength: 5,
      maxLength: 160,
    },
    role: { type: String, enum: ['member', 'admin'], default: 'member' },
    status: { type: String, enum: ['active', 'suspended'], default: 'active' },
    bio: { type: String, trim: true, maxLength: 280, default: '' },
    passwordHash: { type: String, required: true, minLength: 20, maxLength: 300 },
    activeTokenIds: [String],
    lastLoginAt: { type: String, maxLength: 64 },
  },
  {
    strict: 'strip',
    timestamps: true,
  }
);

userSchema.pre('save', (ctx) => {
  if (ctx.document && typeof ctx.document['email'] === 'string') {
    ctx.document['email'] = ctx.document['email'].trim().toLowerCase();
  }
  if (ctx.document && typeof ctx.document['bio'] === 'string') {
    ctx.document['bio'] = ctx.document['bio'].trim();
  }
});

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
