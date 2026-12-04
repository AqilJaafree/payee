// SPDX-License-Identifier: MIT
/**
 * Shared hosting platforms (PRD 6.2 step 1, `SHARED_HOST`). Every tenant lives under the platform's
 * domain, and the platform controls that domain's DNS, so it could claim every tenant's vault. Mostly
 * entries from the private section of the Public Suffix List (publicsuffix.org), as a curated subset;
 * add more through `PayeeConfig.sharedSuffixes`. A `*.` prefix is treated like the plain suffix.
 */
export const SHARED_SUFFIXES: readonly string[] = [
  // Vercel, Netlify, Cloudflare, GitHub, GitLab, Bitbucket
  "vercel.app", "vercel.dev", "now.sh", "netlify.app", "netlify.com", "pages.dev", "workers.dev", "trycloudflare.com",
  "github.io", "githubusercontent.com", "github.dev", "app.github.dev", "gitlab.io", "bitbucket.io",
  // Google, Firebase
  "appspot.com", "web.app", "firebaseapp.com", "cloudfunctions.net", "run.app", "googleusercontent.com", "blogspot.com",
  // AWS, Azure, DigitalOcean
  "amazonaws.com", "cloudfront.net", "elasticbeanstalk.com", "awsapprunner.com", "amplifyapp.com", "on.aws",
  "azurewebsites.net", "azurestaticapps.net", "cloudapp.net", "cloudapp.azure.com", "azureedge.net", "azurefd.net",
  "ondigitalocean.app", "digitaloceanspaces.com",
  // App hosts
  "herokuapp.com", "herokudns.com", "onrender.com", "fly.dev", "edgeapp.net", "railway.app", "up.railway.app",
  "deno.dev", "deno.net", "glitch.me", "repl.co", "replit.app", "replit.dev", "koyeb.app", "northflank.app",
  "zeabur.app", "cyclic.app", "val.run", "web.val.run", "modal.run", "hf.space", "streamlit.app", "lovable.app",
  "pythonanywhere.com", "codesandbox.io", "csb.app", "stackblitz.io", "webcontainer.io", "surge.sh",
  "readthedocs.io", "webflow.io", "wixsite.com", "myshopify.com", "wordpress.com", "framer.app", "framer.website",
  "supabase.co", "pinata.cloud", "ipfs.dweb.link", "fleek.co", "on-fleek.app", "4everland.app",
  // Tunnels and dynamic DNS
  "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok.dev", "loca.lt", "serveo.net", "duckdns.org", "ddns.net",
  "dyndns.org", "no-ip.org", "freedns.org",
];

/** The shared suffix `host` is under (not equal to), or null. */
export function sharedSuffixOf(host: string, extra: readonly string[] = []): string | null {
  for (const raw of [...SHARED_SUFFIXES, ...extra]) {
    const suffix = raw.replace(/^\*\./, "").toLowerCase();
    if (host.endsWith("." + suffix)) return suffix;
  }
  return null;
}
