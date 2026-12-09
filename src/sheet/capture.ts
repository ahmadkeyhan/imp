type CaptureJob = {
  hash: string;
  canvas: HTMLCanvasElement;
  signal: AbortSignal;
  onError: () => void;
};

const queue: CaptureJob[] = [];
let capturing = false;

function capture({ hash, canvas, signal, onError }: CaptureJob, done: () => void) {
  const url = new URL('./', location.href);
  url.searchParams.set('s', hash);
  url.searchParams.set('c', 'true');
  const frame = document.createElement('iframe');
  frame.src = url.href;
  frame.width = String(canvas.width);
  frame.height = String(canvas.height);
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;top:0;left:0;border:0;opacity:0;pointer-events:none';

  function finish() {
    clearTimeout(timeout);
    window.removeEventListener('message', onCapture);
    signal.removeEventListener('abort', finish);
    frame.remove();
    done();
  }

  function fail() {
    onError();
    finish();
  }

  function onCapture(event: MessageEvent) {
    if (event.origin !== url.origin || event.source !== frame.contentWindow || event.data?.id !== 'bootloader:capture') return;
    const source = frame.contentDocument?.querySelector('canvas');
    const context = canvas.getContext('2d');
    if (!source?.width || !source.height || !context) {
      fail();
      return;
    }
    canvas.width = source.width;
    canvas.height = source.height;
    context.drawImage(source, 0, 0);
    finish();
  }

  const timeout = window.setTimeout(fail, 20_000);
  window.addEventListener('message', onCapture);
  signal.addEventListener('abort', finish, { once: true });
  document.body.append(frame);
}

function pump() {
  if (capturing) return;
  let job = queue.shift();
  while (job?.signal.aborted) job = queue.shift();
  if (!job) return;

  capturing = true;
  capture(job, () => {
    capturing = false;
    requestAnimationFrame(pump);
  });
}

export function captureThumbnail(job: CaptureJob) {
  queue.push(job);
  pump();
}
