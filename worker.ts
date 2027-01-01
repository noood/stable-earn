import handler from "vinext/server/fetch-handler";
import { enqueueScheduledRefresh, consumeScheduledRefresh, type ScheduledSyncJob } from "@/lib/scheduled-sync";
import { isScheduledSyncEnabled } from "@/lib/db";
import { securityResponseHeaders } from "@/lib/request-security";
import { consumeSplitRefresh, type SplitRefreshJob, type SyncJob } from "@/lib/private-sync/queued-refresh";

type WorkerEnv = Cloudflare.Env & { SYNC_QUEUE: Queue<SyncJob> };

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
  queue(batch: MessageBatch<SyncJob>, env: WorkerEnv) {
    const message = batch.messages[0];
    if (message?.body && typeof message.body === "object" && "type" in message.body && message.body.type === "split-refresh") {
      if (batch.messages.length !== 1) throw new Error("Sync queue requires max_batch_size=1");
      return consumeSplitRefresh(message as Message<SplitRefreshJob>, env.SYNC_QUEUE);
    }
    if (!isScheduledSyncEnabled()) {
      for (const message of batch.messages) message.ack();
      return;
    }
    return consumeScheduledRefresh(batch as MessageBatch<ScheduledSyncJob>, env.SYNC_QUEUE);
  },
} satisfies ExportedHandler<WorkerEnv, SyncJob>;
