import { Schema } from '@gitdb/client';

export const NOTE_COLLECTION = 'app_notes';

export type NoteTag = 'general' | 'work' | 'idea' | 'urgent';
export type NoteStatus = 'active' | 'archived';

export const noteSchema = new Schema(
  {
    title: { type: String, required: true, minLength: 2, maxLength: 140 },
    content: { type: String, required: true, minLength: 1, maxLength: 5000 },
    tag: { type: String, enum: ['general', 'work', 'idea', 'urgent'], default: 'general' },
    status: { type: String, enum: ['active', 'archived'], default: 'active' },
    ownerId: { type: String, required: true, minLength: 24, maxLength: 24 },
    ownerEmail: { type: String, required: true, maxLength: 160 },
  },
  {
    strict: 'strip',
    timestamps: true,
  }
);

export interface NoteDocument extends Record<string, unknown> {
  title: string;
  content: string;
  tag: NoteTag;
  status: NoteStatus;
  ownerId: string;
  ownerEmail: string;
}
