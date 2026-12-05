import { fill } from "../../../core/i18n/fill.js";
import { t, type MessageKey } from "../../../core/i18n/index.js";
import type { LocaleCode } from "../../../shared/constants/enums.js";
import type { NotificationData, NotificationDto, NotificationKindValue } from "../dto/notifications.dto.js";
import type { RecipientRow } from "../repository/notifications.repository.js";

const TEXT_KEYS: Record<NotificationKindValue, { title: MessageKey; body: MessageKey }> = {
  SMALL_WORK_DUE_SOON: {
    title: "notifications.smallWorkDueSoon.title",
    body: "notifications.smallWorkDueSoon.body",
  },
  SMALL_WORK_OVERDUE: {
    title: "notifications.smallWorkOverdue.title",
    body: "notifications.smallWorkOverdue.body",
  },
  OPEN_WORK_OVERDUE: {
    title: "notifications.openWorkOverdue.title",
    body: "notifications.openWorkOverdue.body",
  },
  OWNER_NOTE_REMINDER: {
    title: "notifications.ownerNoteReminder.title",
    body: "notifications.ownerNoteReminder.body",
  },
  FOREMAN_MISSION_REMINDER: {
    title: "notifications.foremanMissionReminder.title",
    body: "notifications.foremanMissionReminder.body",
  },
  PAYMENT_OVERDUE: {
    title: "notifications.paymentOverdue.title",
    body: "notifications.paymentOverdue.body",
  },
  STORE_LOW_STOCK: {
    title: "notifications.storeLowStock.title",
    body: "notifications.storeLowStock.body",
  },
  TODO_OVERDUE: {
    title: "notifications.todoOverdue.title",
    body: "notifications.todoOverdue.body",
  },
};

// The thing the notification is about: the database keeps exactly one of them set.
function entityOf(notification: RecipientRow["notification"]): NotificationDto["entity"] {
  if (notification.ownerNote) {
    return { type: "OWNER_NOTE", id: notification.ownerNote.id, villaId: notification.ownerNote.villaId };
  }
  if (notification.payment) {
    return { type: "PAYMENT", id: notification.payment.id, villaId: notification.payment.villaId ?? "" };
  }
  if (notification.foremanMission) {
    return {
      type: "FOREMAN_MISSION",
      id: notification.foremanMission.id,
      villaId: notification.foremanMission.villaId,
    };
  }
  if (notification.storeItem) {
    return { type: "STORE_ITEM", id: notification.storeItem.id, villaId: "" };
  }
  // A to-do about no villa has an empty villaId.
  if (notification.todo) {
    return { type: "TODO", id: notification.todo.id, villaId: notification.todo.villaId ?? "" };
  }
  if (notification.workItem) {
    return { type: "OPEN_WORK", id: notification.workItem.id, villaId: notification.workItem.villaId };
  }
  return {
    type: "SMALL_WORK",
    id: notification.smallWork?.id ?? "",
    villaId: notification.smallWork?.villaId ?? "",
  };
}

// The data column is written by the job only; anything that is not text reads as empty instead of failing the whole list.
export function dataOf(value: unknown): NotificationData {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const text = (key: string): string => {
    const found = record[key];
    return typeof found === "string" ? found : "";
  };
  return {
    villaNumber: text("villaNumber"),
    description: text("description"),
    contractorName: text("contractorName"),
    endDate: text("endDate"),
  };
}

// The title and body in both languages, made from the kind and the data.
export function textsOf(
  kind: NotificationKindValue,
  data: NotificationData,
): Pick<NotificationDto, "title" | "body"> {
  const values = {
    villa: data.villaNumber,
    description: data.description,
    contractor: data.contractorName,
    endDate: data.endDate,
  };
  const make = (key: MessageKey): Record<LocaleCode, string> => ({
    en: fill(t("en", key), values),
    ar: fill(t("ar", key), values),
  });
  return { title: make(TEXT_KEYS[kind].title), body: make(TEXT_KEYS[kind].body) };
}

export function toNotificationDto(row: RecipientRow): NotificationDto {
  const { notification } = row;
  const data = dataOf(notification.data);
  return {
    id: notification.id,
    kind: notification.kind,
    ...textsOf(notification.kind, data),
    entity: entityOf(notification),
    data,
    read: row.readAt !== null,
    readAt: row.readAt === null ? null : row.readAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
