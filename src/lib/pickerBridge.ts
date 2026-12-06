export interface InAppPickerRequest {
  mode: 'directory' | 'file';
  title: string;
  initialPath?: string;
  extensions?: string[];
  multi?: boolean;
  resolve: (paths: string[] | null) => void;
}

type Listener = (req: InAppPickerRequest | null) => void;

let listener: Listener | null = null;
let currentRequest: InAppPickerRequest | null = null;

export function subscribeInAppPicker(cb: Listener): () => void {
  listener = cb;
  if (currentRequest) cb(currentRequest);
  return () => {
    if (listener === cb) listener = null;
  };
}

export function openInAppPicker(options: {
  mode: 'directory' | 'file';
  title: string;
  initialPath?: string;
  extensions?: string[];
  multi?: boolean;
}): Promise<string[] | null> {
  return new Promise((resolve) => {
    if (currentRequest) {
      currentRequest.resolve(null);
    }
    const req: InAppPickerRequest = {
      ...options,
      resolve: (val) => {
        currentRequest = null;
        listener?.(null);
        resolve(val);
      },
    };
    currentRequest = req;
    listener?.(req);
  });
}
