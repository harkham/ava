// HTTP routes for notifications: the public key to subscribe, the devices and their topics, a test notification.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  deleteDevice,
  listDevices,
  listNotifications,
  markNotificationsRead,
  pushPublicKey,
  saveDevice,
  sendPush,
  setDeviceTopics,
  TOPICS,
  type PushTopic,
} from './core/push.ts';
import { t, translateAll } from './core/language.ts';

const Topics = z.array(z.enum(TOPICS.map((t) => t.id) as [PushTopic, ...PushTopic[]]));
const DeviceParam = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) });

export async function registerPushApi(app: FastifyInstance): Promise<void> {
  app.get('/api/push', async () => ({ publicKey: pushPublicKey(), topics: translateAll(TOPICS), devices: listDevices() }));

  // The subscription the browser has just created (PushSubscription.toJSON()).
  app.post('/api/push/devices', async (req) => {
    const body = z
      .object({
        subscription: z.object({
          endpoint: z.url().startsWith('https://'),
          keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
        }),
        label: z.string().trim().min(1).max(60),
        topics: Topics.default(TOPICS.map((t) => t.id)),
      })
      .parse(req.body);
    return saveDevice({ ...body.subscription, label: body.label, topics: body.topics });
  });

  app.put('/api/push/devices/:id', async (req) => {
    const { id } = DeviceParam.parse(req.params);
    const { topics } = z.object({ topics: Topics }).parse(req.body);
    setDeviceTopics(id, topics);
    return { ok: true };
  });

  app.delete('/api/push/devices/:id', async (req) => {
    deleteDevice(DeviceParam.parse(req.params).id);
    return { ok: true };
  });

  app.post('/api/push/test', async (req) => {
    const { id } = DeviceParam.parse(req.body);
    const result = await sendPush(null, { title: 'Ava', body: t('Notifications are reaching this device.'), url: '#/settings', tag: 'test' }, id);
    if (result.sent === 0) throw Object.assign(new Error(listDevices().find((d) => d.id === id)?.last_error ?? t('Device not found')), { statusCode: 502 });
    return result;
  });

  // The notifications sent (Notifications page), and those just seen there.
  app.get('/api/notifications', async () => listNotifications());
  app.post('/api/notifications/read', async (req) => {
    const { until } = z.object({ until: z.number().int().positive() }).parse(req.body);
    markNotificationsRead(until);
    return { ok: true };
  });
}
