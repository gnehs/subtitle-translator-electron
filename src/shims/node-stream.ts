// `subtitle` imports Node streams at module load for its streaming API, which
// this app never calls. These stand-ins let the module load in the webview.
class StreamUnavailable {
  constructor() {
    throw new Error("Node streams are unavailable in the webview");
  }
}

export const Transform = StreamUnavailable;
export const Duplex = StreamUnavailable;

export default function streamUnavailable(): never {
  throw new Error("Node streams are unavailable in the webview");
}
