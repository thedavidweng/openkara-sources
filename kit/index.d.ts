// SPDX-License-Identifier: MIT

/** A page of results. `next_cursor` is whatever finds the next page, or null at the end. */
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface Resource {
  url: string;
  headers: Record<string, string>;
  expires_at: string | null;
}

export type RefusalReason =
  | "no_play_rights"
  | "trial_clip"
  | "no_media"
  | "unavailable"
  | "sign_in_required"
  | "unsupported_codec"
  | "region_unavailable"
  | "entitlement_unavailable";

export interface Refusal {
  reason: RefusalReason;
  /** Shown to the listener. */
  message: string;
}

export interface TrackIdentity {
  kind: "catalog" | "library" | "upload" | "purchase" | "isrc" | (string & {});
  value: string;
  storefront?: string;
  account_id?: string;
}

export interface Track {
  id: string;
  account_id?: string;
  title: string;
  artists: string[];
  album: string | null;
  duration_ms: number | null;
  artwork: Resource | null;
  /** Set when the service already says the track cannot be played. */
  refusal: Refusal | null;
  isrc?: string | null;
  identities?: TrackIdentity[];
  /** Reverse-DNS namespaced opaque metadata (<= 16 KiB, no credentials or signed URLs). */
  extensions?: Record<string, unknown>;
  key?: string;
  release_year?: number;
  singers?: number;
  liked?: boolean;
  /** BCP 47 codes of the languages the song is sung in, main one first. */
  languages?: string[];
}

export interface Playlist {
  id: string;
  name: string;
  description: string | null;
  artwork: Resource | null;
  track_count: number | null;
  section?: "personal" | "charts" | "featured" | "genres";
}

export type MediaQuality = "efficient" | "high" | "lossless" | "hires";

export interface Media {
  /** The full audio. Its origin has to be in `media_origins`. Mutually exclusive with `backend`/`ref`. */
  url: string;
  backend?: never;
  ref?: never;
  /** Only `Referer`, `User-Agent` and `Cookie`. */
  headers: Record<string, string>;
  /** When the URL stops working. OpenKara asks again after that. */
  expires_at: string | null;
  content_type: string;
  /** `mp3`, without the dot. */
  file_extension: string;
  size_bytes: number | null;
  duration_ms: number | null;
  bit_rate: number | null;
}

export interface NativeMedia {
  /** Host-registered native media backend; manifest must declare `native_media:<backend>`. */
  backend: string;
  /** Opaque bounded reference (<= 4 KiB, no URLs or credentials). */
  ref: string;
  url?: never;
  account_id?: string;
  container?: string;
  codec?: "aac" | "aac-lc" | "alac" | "mp3" | "flac" | "wav" | "vorbis" | "opus" | "aiff";
  quality?: MediaQuality;
  content_type?: string;
  file_extension?: string;
  duration_ms?: number | null;
  size_bytes?: number | null;
}

export interface Multitrack {
  kind: "multitrack";
  container: Record<string, unknown>;
  stems: Record<string, unknown>[];
  report_after_ms?: number;
}

export type Resolution =
  | { kind: "media"; media: Media | NativeMedia }
  | { kind: "refusal"; refusal: Refusal }
  | Multitrack;

export interface PlaybackEvent {
  track_id: string;
  account_id?: string;
  event: "start" | "pause" | "resume" | "seek" | "end";
  occurred_at: string;
  start_position_ms?: number;
  end_position_ms?: number;
  duration_ms?: number;
  end_reason?:
    | "natural_end"
    | "paused"
    | "skipped_forward"
    | "skipped_backward"
    | "changed_item"
    | "scrub_begin"
    | "scrub_end"
    | "exited"
    | "other";
  container?: { type: "album" | "playlist" | "artist" | "radio" | "none"; id?: string };
  playback_mode?: { shuffle?: boolean; repeat?: "off" | "all" | "one"; autoplay?: boolean };
  offline?: boolean;
}

export interface Lyrics {
  format: "ttml" | "lrc";
  text: string;
}

export type Credentials = Record<string, string>;

export interface Verified {
  account: { id: string; display_name: string };
  /** What to keep in the keychain, when that is not exactly what was verified. */
  credentials?: Credentials;
  offline?: { limit: number; valid_until: string | null } | null;
}

export interface SignIn {
  /**
   * For `"flow": "plugin"`: begins a sign-in by QR code or text. `state` is
   * handed to every `poll`.
   */
  start?(): Promise<{
    presentation: { kind: "qr"; content: string; text: string; verification_uri?: string } | { kind: "text"; text: string };
    expires_in_ms: number;
    poll_after_ms?: number;
    state?: unknown;
  }>;
  /** For `"flow": "plugin"`: the credentials once the listener has confirmed. */
  poll?(state: any): Promise<"pending" | "expired" | Credentials>;
  /**
   * Asks the service whose credentials these are. Runs after a sign-in and
   * each time OpenKara starts the source. Fails with `session_expired` when
   * the service no longer accepts them.
   */
  verify(credentials: Credentials): Promise<Verified>;
  /** Drops what the source remembers about an account. Runs whenever the session changes. */
  reset?(): void;
}

/** Leave out what the service cannot do, and leave its capability out of the manifest. */
export interface Methods {
  signIn?: SignIn;
  search?(params: { query: string; cursor: string | null }): Promise<Page<Track>>;
  liked_tracks?(params: { cursor: string | null }): Promise<Page<Track>>;
  playlists?(params: { cursor: string | null }): Promise<Page<Playlist>>;
  "playlist.tracks"?(params: { playlist_id: string; cursor: string | null }): Promise<Page<Track> & { playlist: Playlist }>;
  "tracks.get"?(params: { track_ids: string[] }): Promise<{ items: Track[]; missing_ids: string[] }>;
  "media.resolve"?(params: { track_id: string; purpose: "preview" | "import" | "offline"; quality?: MediaQuality }): Promise<Resolution>;
  "lyrics.get"?(params: { track_id: string; language?: string; script?: string }): Promise<{ lyrics: Lyrics | null }>;
  similar_tracks?(params: { track_id: string; cursor: string | null }): Promise<Page<Track>>;
  "tracks.like"?(params: { track_id: string; liked: boolean }): Promise<{ liked: boolean }>;
  "plays.report"?(params: { plays: { track_id: string; played_at: string }[] }): Promise<{}>;
  "playback.events"?(params: { events: PlaybackEvent[] }): Promise<{}>;
}

export type ErrorCode =
  | "authentication_required"
  | "session_expired"
  | "challenge_expired"
  | "invalid_request"
  | "invalid_cursor"
  | "not_found"
  | "network"
  | "rate_limited"
  | "busy"
  | "cancelled"
  | "unsupported_operation"
  | "source_unavailable"
  | "internal";

export declare const session: {
  state: "signed_out" | "signed_in" | "expired";
  account: { id: string; display_name: string } | null;
  offline: { limit: number; valid_until: string | null } | null;
  credentials: Credentials | null;
};

/** What the host offers, captured from the describe handshake. */
export declare const host: {
  /** Core capabilities and registered native media backends, as "native_media:<backend>". */
  capabilities: string[];
  /** The protocol minor the host speaks. */
  minor: number;
};

/** Whether the host supports a capability such as "native_media:apple". */
export declare function hostSupports(capability: string): boolean;

export declare function defineSource(manifest: object, methods: Methods): object;
export declare function fail(code: ErrorCode, message?: string): never;
export declare function refuse(reason: RefusalReason, message: string): Resolution;
export declare function request(url: string, options?: RequestOptions): Promise<any>;
export declare function query(params: Record<string, string | number | boolean>): string;
export declare function artwork(url: string | null | undefined): Resource | null;
export declare function mediaUrls(urls: (string | null | undefined)[]): string[];
export declare function numberFrom(cursor: string | null, first: number): number;
export interface TimedLine {
  /** Milliseconds from the start of the song, here and in the words. */
  start: number;
  end: number;
  words: { start: number; end: number; text: string }[];
}
export declare function wordLyrics(lines: TimedLine[]): Lyrics | null;
export declare function withoutCredits<T extends { text: string } | TimedLine>(lines: T[]): T[];

export interface RequestOptions {
  method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  responseType?: "text" | "json" | "bytes";
}

type Binary = string | Uint8Array | ArrayBuffer;
type AesOptions = { mode: "ecb" | "cbc" | "ctr" | "gcm"; key: Binary; iv?: Binary; padding?: "pkcs7" | "none"; aad?: Binary };

declare global {
  /** All that a source can reach outside itself. There is no fetch, URL, TextDecoder or Buffer. */
  const openkara: {
    request(options: RequestOptions & { url: string }): Promise<{
      status: number;
      url: string;
      headers: Record<string, string>;
      setCookies: string[];
      body: any;
    }>;
    crypto: {
      digest(algorithm: "md5" | "sha1" | "sha256" | "sha384" | "sha512", data: Binary): Uint8Array;
      hmac(algorithm: "md5" | "sha1" | "sha256" | "sha384" | "sha512", key: Binary, data: Binary): Uint8Array;
      aesEncrypt(options: AesOptions, data: Binary): Uint8Array;
      aesDecrypt(options: AesOptions, data: Binary): Uint8Array;
      rsaPublic(key: { pem: string } | { modulus: Binary; exponent: Binary }, data: Binary): Uint8Array;
      randomBytes(length: number): Uint8Array;
    };
    encoding: {
      base64Encode(data: Binary, options?: { urlSafe?: boolean; padding?: boolean }): string;
      base64Decode(text: string): Uint8Array;
      hexEncode(data: Binary): string;
      hexDecode(text: string): Uint8Array;
      utf8Encode(text: string): Uint8Array;
      utf8Decode(data: Binary): string;
    };
    storage: {
      get(key: string): string | undefined;
      set(key: string, value: string): void;
      remove(key: string): void;
      clear(): void;
      keys(): string[];
    };
    log: Record<"debug" | "info" | "warn" | "error", (message: unknown, fields?: object) => void>;
  };
}
