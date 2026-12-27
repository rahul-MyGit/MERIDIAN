import {
  account,
  fill,
  id,
  marketId,
  order,
  position,
  priceUpdate,
  reservation,
  timestamp,
} from '@meridian/types';
import { z } from 'zod';
import { cancelOrderRequest, createOrderRequest, exchangeError } from './api';

export const schemaVersion = 1;

const metadata = {
  version: z.literal(schemaVersion),
  commandId: id,
  correlationId: id,
};

const command = z.strictObject({ ...metadata, receivedAt: timestamp });
export const engineCommand = z
  .discriminatedUnion('type', [
    command.extend({
      type: z.literal('order.create'),
      accountId: id,
      expiresAt: timestamp,
      data: createOrderRequest,
    }),
    command.extend({ type: z.literal('order.cancel'), accountId: id, data: cancelOrderRequest }),
    command.extend({
      type: z.literal('price.update'),
      data: priceUpdate,
    }),
    command.extend({
      type: z.literal('funding.settle'),
      data: z.strictObject({ marketId, settlementTime: timestamp }),
    }),
  ])
  .refine((c) => c.type !== 'order.create' || c.expiresAt > c.receivedAt, {
    message: 'Order expiry must follow receipt',
    path: ['expiresAt'],
  });

const event = z.strictObject({
  ...metadata,
  eventId: id,
  occurredAt: timestamp,
  sequence: z.int().positive(),
});

export const engineEvent = z.discriminatedUnion('type', [
  event.extend({ type: z.literal('order.updated'), data: order }),
  event.extend({ type: z.literal('trade.executed'), data: fill }),
  event.extend({ type: z.literal('position.updated'), data: position }),
  event.extend({ type: z.literal('balance.updated'), data: account }),
  event.extend({ type: z.literal('reservation.updated'), data: reservation }),
  event.extend({ type: z.literal('command.rejected'), data: exchangeError }),
]);

export type EngineCommand = z.infer<typeof engineCommand>;
export type EngineEvent = z.infer<typeof engineEvent>;
