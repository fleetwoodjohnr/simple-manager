// Public keys whose signature on release-meta.json is trusted (src/main/release-meta.ts). The private key is kept
// offline by the maintainer (~/.config/simple-manager-release), never in CI. To rotate: add the new key here, release,
// then sign with the new key; remove the old one a release later.
export const RELEASE_KEYS = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEADi6vwEb0VkY2nCZgZzkQHHEN6jhmq/rjTt8ziU44lIE=
-----END PUBLIC KEY-----`
]
