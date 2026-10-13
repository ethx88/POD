import {useEffect, useRef, useState} from 'react';
import type {Job} from '../../shared/types';
import {EMPTY_STREAM, applyStreamEvent, jobBlocks} from './ai-stream.mjs';
import type {StreamEvent, StreamState} from './ai-stream.mjs';

// Chunks arrive every few milliseconds; the view only needs the newest snapshot a few times per second.
const COMMIT_INTERVAL_MS = 80;

// Follows a queued or running job over server-sent events. A settled job renders straight from its record.
export function useJobStream(job: Job, onDone: () => void) {
  const live = job.status === 'queued' || job.status === 'running';
  const [stream, setStream] = useState<StreamState>(EMPTY_STREAM);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (!live || typeof EventSource === 'undefined') return;
    let current = EMPTY_STREAM;
    let frame = 0;
    let committedAt = 0;
    const commit = (now: number) => {
      if (now - committedAt < COMMIT_INTERVAL_MS) {
        frame = requestAnimationFrame(commit);
        return;
      }
      frame = 0;
      committedAt = now;
      setStream(current);
    };
    const source = new EventSource(`/api/ai/stream/${encodeURIComponent(job.id)}`);
    source.onmessage = (message) => {
      let event: StreamEvent;
      try { event = JSON.parse(message.data); } catch { return; }
      current = applyStreamEvent(current, event);
      if (event.type === 'done') {
        // The last chunks must not wait for the next frame: a hidden tab never gets one.
        cancelAnimationFrame(frame);
        frame = 0;
        source.close();
        setStream(current);
        onDoneRef.current();
      } else if (!frame) frame = requestAnimationFrame(commit);
    };
    return () => {
      cancelAnimationFrame(frame);
      source.close();
    };
  }, [job.id, live]);

  // Until the refreshed record lands, the final stream event is the freshest copy of the job.
  const settled = live ? stream.job : undefined;
  const shown = settled ?? job;
  return {
    job: shown,
    blocks: live && !settled && stream.blocks.length ? stream.blocks : jobBlocks(shown),
    // Once the stream has answered it is ahead of the polled record, whose label may already be over.
    progress: live && !settled ? (stream === EMPTY_STREAM ? job.progress : stream.progress) : undefined,
    streaming: live && !settled,
  };
}
