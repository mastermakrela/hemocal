// The files that add an account to a device. They need nothing from the server, so this works without its Wasm.

const file = (type, body) => new Response(body, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });

const encoder = new TextEncoder();
const pems = (text) => Array.from(text.matchAll(/-----BEGIN [^-]+-----([^-]+)-----END/g), ([, base64]) => Uint8Array.from(atob(base64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

/** One value in DER, the format of certificates and signatures. */
function der(tag, ...parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : size < 65_536 ? [0x82, size >> 8, size & 255] : [0x83, size >> 16, (size >> 8) & 255, size & 255];
  const out = new Uint8Array(1 + length.length + size);
  out.set([tag, ...length]);
  let at = 1 + length.length;
  for (const part of parts) out.set(part, at), (at += part.length);
  return out;
}

/** The values inside a DER value, each with its header. */
function inside(value) {
  const read = (at) => {
    const long = value[at + 1] & 128 ? value[at + 1] & 127 : 0;
    const start = at + 2 + long;
    return [start, start + (long ? value.subarray(at + 2, start).reduce((sum, byte) => sum * 256 + byte, 0) : value[at + 1])];
  };
  const out = [];
  for (let [at, end] = read(0); at < end; ) {
    const [, next] = read(at);
    out.push(value.subarray(at, next));
    at = next;
  }
  return out;
}

/** Wraps `content` in a signature, as RFC 5652 describes. */
async function signed(content, { certificate, key }) {
  const certificates = pems(certificate);
  const [first, second, third, fourth] = inside(inside(certificates[0])[0]);
  const [serial, issuer] = first[0] === 0xa0 ? [second, fourth] : [first, third];
  const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const signature = new Uint8Array(await crypto.subtle.sign(rsa, await crypto.subtle.importKey("pkcs8", pems(key)[0], rsa, false, ["sign"]), content));

  const id = (...bytes) => der(0x06, new Uint8Array(bytes));
  const pkcs = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01];
  const one = der(0x02, [1]), none = der(0x05);
  const sha256 = der(0x30, id(0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01), none);
  const signer = der(0x30, one, der(0x30, issuer, serial), sha256, der(0x30, id(...pkcs, 1, 1), none), der(0x04, signature));
  const data = der(0x30, id(...pkcs, 7, 1), der(0xa0, der(0x04, content)));
  return der(0x30, id(...pkcs, 7, 2), der(0xa0, der(0x30, one, der(0x31, sha256), data, der(0xa0, ...certificates), der(0x31, signer))));
}

/** The file that adds the account to an iPhone, iPad or Mac. */
export async function appleProfile({ url, user, password, name, sign }) {
  const { hostname, port } = new URL(url);
  const xml = (text) => String(text).replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const title = xml(name ?? hostname);
  // The same identifier every time, so that installing it again replaces the account.
  const id = `${hostname.split(".").reverse().join(".")}.caldav.${xml(user)}`;
  const common = (type, id) => `<key>PayloadType</key><string>${type}</string><key>PayloadVersion</key><integer>1</integer>
    <key>PayloadIdentifier</key><string>${id}</string><key>PayloadUUID</key><string>${crypto.randomUUID()}</string>
    <key>PayloadDisplayName</key><string>${title}</string>`;
  const profile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  ${common("Configuration", id)}
  <key>PayloadContent</key><array><dict>
    ${common("com.apple.caldav.account", `${id}.account`)}
    <key>CalDAVAccountDescription</key><string>${title}</string>
    <key>CalDAVHostName</key><string>${hostname}</string>
    <key>CalDAVPort</key><integer>${port || 443}</integer>
    <key>CalDAVUseSSL</key><true/>
    <key>CalDAVUsername</key><string>${xml(user)}</string>
    <key>CalDAVPassword</key><string>${xml(password)}</string>
  </dict></array>
</dict></plist>
`;
  const response = file("application/x-apple-aspen-config", sign ? await signed(encoder.encode(profile), sign) : profile);
  response.headers.set("Content-Disposition", 'attachment; filename="calendar.mobileconfig"');
  return response;
}

/** What DAVx⁵ on Android reads when it's opened with `davx5://setup?config=<address of this answer>`. */
export function davx5Setup({ url, user, password }) {
  return file("application/json", JSON.stringify({ baseRoot: String(url), basicAuth: { username: String(user), password } }));
}
