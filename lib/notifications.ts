import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";

type NotificationInput = {
  userId: string;
  category: string;
  title: string;
  message: string;
  href: string;
  sourceKey: string;
};

export function createNotification(input: NotificationInput): void {
  const preference = db.prepare("SELECT enabled FROM notification_preferences WHERE user_id=? AND category=?")
    .get(input.userId, input.category) as { enabled: number } | undefined;
  if (preference?.enabled === 0) return;

  db.prepare(`INSERT INTO user_notifications (id,user_id,category,title,message,href,source_key)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(source_key) DO NOTHING`)
    .run(randomUUID(), input.userId, input.category, input.title, input.message, input.href, input.sourceKey);
}
