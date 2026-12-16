import { Inject, Injectable, Logger } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';
import nodemailer, { Transporter } from 'nodemailer';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** Designed version of the same message; mail programs that cannot show it use `text`. */
  html?: string;
}

/**
 * Sends email. With MAIL_DRIVER=smtp it goes out through the company's mail server (any provider
 * speaks SMTP). With "log" nothing leaves the machine: messages are kept in memory so developers
 * and tests can read them. Production refuses the "log" driver at start-up.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly transport?: Transporter;
  /** The last messages, newest last. Only filled by the "log" driver. */
  readonly outbox: Mail[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.MAIL_DRIVER === 'smtp') {
      this.transport = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        requireTLS: !env.SMTP_SECURE,
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
    }
  }

  /**
   * Sends without making the request wait. On Vercel the function is frozen as soon as the reply goes
   * out, which killed fire-and-forget mail ("Connection timeout", 23 Nov 2026); waitUntil keeps the
   * function alive until the send finishes. Outside Vercel waitUntil does nothing and the promise simply runs.
   */
  sendInBackground(mail: Mail): void {
    const job = new Promise<void>((resolve) => setImmediate(resolve)).then(() => this.send(mail));
    waitUntil(job);
  }

  /** Never throws: a mail failure must not break the request that caused it. Returns whether it was sent. */
  async send(mail: Mail): Promise<boolean> {
    if (!this.transport) {
      this.outbox.push(mail);
      if (this.outbox.length > 50) this.outbox.shift();
      return true;
    }
    try {
      const sent = await this.transport.sendMail({
        from: this.env.MAIL_FROM,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      });
      const accepted = sent.accepted ?? [];
      const rejected = sent.rejected ?? [];
      // The mail server's own answer: which addresses it took and which it refused, so a mail that never arrived can be traced.
      this.logger.log(
        `email '${mail.subject}' to ${mail.to}: accepted ${accepted.length}, rejected ${rejected.length}${rejected.length ? ' (' + rejected.join(', ') + ')' : ''}`,
      );
      return accepted.length > 0;
    } catch (err) {
      this.logger.error(
        `email '${mail.subject}' to ${mail.to} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }
}
