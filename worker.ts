import handler from "vinext/server/fetch-handler";
import { enqueueScheduledRefresh, consumeScheduledRefresh, type ScheduledSyncJob } from "@/lib/scheduled-sync";
import { isScheduledSyncEnabled } from "@/lib/db";
import { securityResponseHeaders } from "@/lib/request-security";

type WorkerEnv = Cloudflare.Env & { SYNC_QUEUE: Queue<ScheduledSyncJob> };

export default {
  async fetch(request: Request, env: WorkerEnv, context: ExecutionContext) {
    const response = await handler.fetch(request, env, context);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(securityResponseHeaders)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  scheduled(controller: ScheduledController, env: WorkerEnv, context: ExecutionContext) {
    if (!isScheduledSyncEnabled()) return;
    context.waitUntil(enqueueScheduledRefresh(env.SYNC_QUEUE, controller.scheduledTime));
  },
  queue(batch: MessageBatch<ScheduledSyncJob>) {
    if (!isScheduledSyncEnabled()) {
      for (const message of batch.messages) message.ack();
      return;
    }
    return consumeScheduledRefresh(batch);
  },
} satisfies ExportedHandler<WorkerEnv, ScheduledSyncJob>;
