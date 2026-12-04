import type { DocumentRecord } from '@gitdb/client';
import type { UserDocument } from '../models/user.model.js';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: 'member' | 'admin';
  status: 'active' | 'suspended';
  bio: string;
  activeSessionCount: number;
  lastLoginAt: string | null;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  revision: string;
  path: string;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeIfMatchHeader(headerVal: string | undefined): string {
  if (!headerVal) {
    return '';
  }
  let clean = headerVal.trim();
  if (clean.startsWith('W/')) {
    clean = clean.slice(2).trim();
  }
  if (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) {
    clean = clean.slice(1, -1);
  }
  return clean.trim();
}

export function toPublicUser(record: DocumentRecord<UserDocument>): PublicUser {
  const doc = record.document;
  return {
    id: doc._id,
    name: doc.name,
    email: doc.email,
    role: doc.role,
    status: doc.status,
    bio: doc.bio ?? '',
    activeSessionCount: Array.isArray(doc.activeTokenIds) ? doc.activeTokenIds.length : 0,
    lastLoginAt: doc.lastLoginAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    revision: record.revision,
    path: record.path,
  };
}
