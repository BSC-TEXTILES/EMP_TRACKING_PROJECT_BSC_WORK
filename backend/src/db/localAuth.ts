const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1)$/i;

/**
 * MySQL 8 asks for its public key at the first sign-in after a restart, and the driver refuses to
 * fetch it over a connection without TLS because somebody on the network could swap it. A database
 * on this same computer has no network in between, so only there the key may be fetched.
 */
export const localAuth = (host: string): { allowPublicKeyRetrieval: boolean } => ({ allowPublicKeyRetrieval: LOOPBACK.test(host) });
