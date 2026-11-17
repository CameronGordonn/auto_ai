// Publishes approved works to a single repo owned by a declared bot/machine account.
// Uses the REST "create or update file contents" endpoint. Credentials live only here, never in prompts.
import type { Artifact } from '../studio/artifacts.js';
import { exportFiles, slug } from '../studio/export.js';

export interface PublishInput {
  artifact: Artifact;
  title: string;
  description: string; // already includes the disclosure
  priceUsd?: number;
}

export interface PublishResult {
  url: string | null;
  note: string;
  externalId?: string; // the store's id for the listing, used to match sales
}

export interface Publisher {
  publish(p: PublishInput): Promise<PublishResult>;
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

  async publish({ artifact, title, description }: PublishInput) {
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
