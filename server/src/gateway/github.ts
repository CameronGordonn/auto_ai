// Publishes approved works to a single repo owned by a declared bot/machine account.
// Uses the REST "create or update file contents" endpoint. Credentials live only here, never in prompts.
import type { Artifact } from '../studio/artifacts.js';
import { exportFiles, slug } from '../studio/export.js';
import type { OfferKind } from './policy.js';

export interface PublishInput {
  /** 'work' (default) sells or shares one artifact; the others are shop-only. */
  kind?: OfferKind;
  artifact?: Artifact; // for 'work'
  artifacts?: Artifact[]; // for 'bundle'
  title: string;
  description: string; // already includes the gateway's disclosure or support note
  priceUsd?: number;
  payWhatYouWant?: boolean;
}

export interface PublishResult {
  url: string | null;
  note: string;
  externalId?: string; // the store's id for the listing, used to match sales
}

export interface Publisher {
  publish(p: PublishInput): Promise<PublishResult>;
  /** Change a live listing's price. Stores that can't do this leave it undefined. */
  reprice?(externalId: string, priceUsd: number, payWhatYouWant: boolean): Promise<void>;
}

export class GitHubPublisher implements Publisher {
  constructor(
    private token: string,
    private repo: string, // "owner/name"
    private branch = 'main',
    private fetchImpl: typeof fetch = fetch,
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('GITHUB_REPO must look like owner/name');
  }

  static fromEnv(env = process.env): GitHubPublisher | null {
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return null;
    return new GitHubPublisher(env.GITHUB_TOKEN, env.GITHUB_REPO, env.GITHUB_BRANCH ?? 'main');
  }

  private async put(path: string, content: string | Buffer, message: string): Promise<void> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${this.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ message, content: Buffer.from(content).toString('base64'), branch: this.branch }),
    });
    if (!res.ok) throw new Error(`github ${res.status} on ${path}: ${(await res.text()).slice(0, 300)}`);
  }

  async publish({ kind = 'work', artifact, title, description }: PublishInput) {
    if (kind !== 'work' || !artifact) throw new Error('GitHub publishes single works only');
    const dir = `${artifact.kind}/${String(artifact.id).padStart(4, '0')}-${slug(title)}`;
    const readme = `# ${title}\n\n${description}\n`;
    const msg = `Release #${artifact.id}: ${title}`;
    for (const f of exportFiles(artifact)) await this.put(`${dir}/${f.name}`, f.data, msg);
    if (artifact.kind === 'art') await this.put(`${dir}/program.json`, artifact.source, msg);
    await this.put(`${dir}/README.md`, readme, msg);
    return { url: `https://github.com/${this.repo}/tree/${this.branch}/${dir}`, note: 'published to GitHub' };
  }
}

/** Shop listings are created by you in the store dashboard; this prepares the listing package. */
export class ManualShopPublisher implements Publisher {
  async publish() {
    return { url: null, note: 'approved: list it in your store, then mark it listed' };
  }
}
