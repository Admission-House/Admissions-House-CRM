'use client';

import { ArrowLeft, Mail, MessageCircle, MessageSquareText, PhoneCall, Trash2, Video } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { RecommendedTab, ShortlistTab } from '@/components/leads/admissions-tabs';
import { CallsTab } from '@/components/leads/calls-tab';
import { CustomFieldsPanel } from '@/components/leads/custom-fields-panel';
import { DeleteLeadModal } from '@/components/leads/delete-lead-modal';
import { DocumentsTab } from '@/components/leads/documents-tab';
import {
  AssignPanel,
  StatusPanel,
  Timeline,
  type LeadDetail,
} from '@/components/leads/lead-panels';
import { CopyButton } from '@/components/ui/copy-button';
import {
  PartnerPanel,
  SentColleges,
  sentColleges,
  type Submission,
} from '@/components/leads/partner-panel';
import { ProfileTab } from '@/components/leads/profile-tab';
import { VideoModal } from '@/components/leads/video-modal';
import { LogCallModal, recordDial, telHref } from '@/components/leads/log-call-modal';
import { Avatar, Badge, Button, Card, Notice, Panel, Spinner, Tabs } from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { whatsappLink } from '@/lib/communications';
import { usePhoneReady } from '@/lib/use-phone';
import { fmtDate, fmtDateTime, fmtPhone, fromNow } from '@/lib/format';
import { useApi } from '@/lib/use-api';
import { useBackToList } from '@/lib/lead-list-context';

const INTENT_TONE = { hot: 'bad', warm: 'warn', cold: 'info' } as const;

const TABS = [
  { key: 'activity', label: 'Activity' },
  { key: 'profile', label: 'Profile' },
  { key: 'recommended', label: 'Recommended' },
  { key: 'shortlisted', label: 'Shortlisted' },
  { key: 'nidnp', label: 'DNP' },
  { key: 'documents', label: 'Documents' },
  { key: 'reconciled', label: 'Reconciled colleges' },
  { key: 'calls', label: 'Calls' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium text-ink">
        {children || <span className="font-normal text-subtle">Not set</span>}
      </dd>
    </div>
  );
}

function Workspace() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useAuth();
  const phoneReady = usePhoneReady();
  const lead = useApi<LeadDetail>(`/leads/${id}`);
  // How many colleges sit in each list, shown on the tabs so the counsellor sees at once what is shortlisted and what is DNP.
  const shortlisted = useApi<unknown[]>(can('lead.read') ? `/leads/${id}/shortlists` : null, {
    view: 'active',
  });
  const dnp = useApi<unknown[]>(can('lead.read') ? `/leads/${id}/shortlists` : null, {
    view: 'ni_dnp',
  });
  // Colleges the lead was sent to are shortlisted too (or DNP), so they are counted and listed with the others.
  const submissions = useApi<Submission[]>(
    can('lead.read') ? `/leads/${id}/partner-submissions` : null,
  );
  const [version, setVersion] = useState(0);
  const [calling, setCalling] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Shown only when the company has set video up (Agora keys in the environment).
  const video = useApi<{ enabled: boolean }>(
    can('video.host') ? '/communications/status' : null,
    undefined,
    { live: false },
  );
  const [callMessage, setCallMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [logging, setLogging] = useState(false);

  const requested = params.get('tab');
  const tab: TabKey = TABS.some((t) => t.key === requested) ? (requested as TabKey) : 'activity';
  const setTab = (key: TabKey) =>
    router.replace(`/leads/${id}${key === 'activity' ? '' : `?tab=${key}`}`, { scroll: false });

  // Back to the list the lead was opened from: same section, filters, sort and page (see lead-list-context).
  const back = useBackToList(id);

  const changed = () => {
    lead.reload();
    shortlisted.reload();
    dnp.reload();
    submissions.reload();
    setVersion((v) => v + 1);
  };

  async function call() {
    setCalling(true);
    setCallMessage(null);
    try {
      await api(`/leads/${id}/call`, { method: 'POST', body: {} });
      setCallMessage({
        tone: 'ok',
        text: 'Calling your phone now. Pick it up and the student will be connected.',
      });
    } catch (e) {
      setCallMessage({ tone: 'bad', text: errorText(e, 'Cannot reach the server.') });
    } finally {
      setCalling(false);
    }
  }

  if (lead.loading && !lead.data) return <Spinner />;
  if (lead.error && !lead.data) {
    return (
      <div className="space-y-4">
        <Notice tone="bad">
          {lead.error.status === 404
            ? 'This lead does not exist, or it is not one you can see.'
            : lead.error.message}
        </Notice>
        <Link
          href={back}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Back to leads
        </Link>
      </div>
    );
  }
  const l = lead.data;
  if (!l) return null;

  const sent = sentColleges(submissions.data ?? []);
  const sentActive = sent.filter((s) => !s.dnp);
  const sentDnp = sent.filter((s) => s.dnp);
  const sentCards = (items: Submission[]) =>
    items.length > 0 ? (
      <SentColleges lead={l} items={items} onChanged={submissions.reload} />
    ) : undefined;
  const count = (own: unknown[] | null, fromPartners: number) =>
    own ? own.length + fromPartners : undefined;

  return (
    <>
      <Card className="mb-4 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href={back}
              aria-label="Back to leads"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted hover:bg-head hover:text-ink"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <Avatar name={l.name} size={40} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-base font-semibold text-ink">{l.name}</h1>
                <Badge
                  tone={l.status.queue === 'missed' ? 'bad' : l.status.isOpen ? 'brand' : 'neutral'}
                >
                  {l.status.name}
                  {l.substatus ? ` · ${l.substatus.name}` : ''}
                </Badge>
                {l.intent && <Badge tone={INTENT_TONE[l.intent]}>{l.intent}</Badge>}
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                <span>
                  LEAD ID: <span className="tabular font-semibold text-ink">{l.leadNo}</span>
                </span>
                {/* Plain text, so it can be selected with a double click and copied; the Email button below opens the mail program. */}
                <span className="inline-flex items-center gap-0.5">
                  <span className="tabular select-all text-base font-semibold text-ink">
                    {fmtPhone(l.phone)}
                  </span>
                  <CopyButton
                    value={
                      l.phone.length === 12 && l.phone.startsWith('91') ? l.phone.slice(2) : l.phone
                    }
                    label="phone number"
                  />
                </span>
                {l.email && (
                  <span className="inline-flex items-center gap-0.5">
                    <span className="select-all break-all text-base font-medium text-ink">
                      {l.email}
                    </span>
                    <CopyButton value={l.email} label="email address" />
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Opened on the person's own phone or computer, so no calling provider is needed. */}
            <a
              href={whatsappLink(l.phone)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-head"
            >
              <MessageCircle className="h-4 w-4 text-ok" aria-hidden /> WhatsApp
            </a>
            <a
              href={`sms:+${l.phone.replace(/\D/g, '')}`}
              className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-head"
            >
              <MessageSquareText className="h-4 w-4 text-info" aria-hidden /> SMS
            </a>
            {l.email && (
              <a
                href={`mailto:${l.email}`}
                className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-head"
              >
                <Mail className="h-4 w-4 text-muted" aria-hidden /> Email
              </a>
            )}
            {can('video.host') && video.data?.enabled && l.status.isOpen && (
              <Button variant="secondary" onClick={() => setVideoOpen(true)}>
                <Video className="h-4 w-4" aria-hidden /> Video
              </Button>
            )}
            {can('call.place') && phoneReady && l.status.isOpen && (
              <Button variant="accent" onClick={() => void call()} loading={calling}>
                <PhoneCall className="h-4 w-4" aria-hidden /> Call
              </Button>
            )}
            {/* No calling provider: the call is made from the counsellor's own mobile, then its result is written down so it counts. */}
            {can('call.place') && !phoneReady && (
              <a
                href={telHref(l.phone)}
                onClick={() => {
                  setLogging(true);
                  recordDial(id).catch((e) => setCallMessage({ tone: 'bad', text: errorText(e) }));
                }}
                title="Opens your phone's dialer, then asks how the call went"
                className="inline-flex h-9 items-center gap-2 rounded-md bg-brand px-3 text-sm font-medium text-white transition-colors hover:bg-brand-600"
              >
                <PhoneCall className="h-4 w-4" aria-hidden /> Call
              </a>
            )}
            {can('lead.delete') && (
              <Button variant="secondary" onClick={() => setDeleting(true)}>
                <Trash2 className="h-4 w-4 text-bad" aria-hidden /> Delete lead
              </Button>
            )}
          </div>
        </div>
        {logging && (
          <LogCallModal
            leadId={id}
            leadName={l.name}
            phone={l.phone}
            onClose={() => setLogging(false)}
            onSaved={(text) => {
              setLogging(false);
              setCallMessage({ tone: 'ok', text });
              changed();
            }}
          />
        )}
        {deleting && (
          <DeleteLeadModal
            lead={l}
            onClose={() => setDeleting(false)}
            onDeleted={() => router.replace(back)}
          />
        )}
        {videoOpen && (
          <VideoModal
            leadId={id}
            leadName={l.name}
            phone={l.phone}
            onClose={() => setVideoOpen(false)}
          />
        )}
        {callMessage && (
          <div className="border-t border-line px-4 py-2.5">
            <Notice tone={callMessage.tone}>{callMessage.text}</Notice>
          </div>
        )}
        <Tabs
          label="Lead sections"
          tabs={TABS.map((t) => ({
            key: t.key,
            label: t.label,
            count:
              t.key === 'shortlisted'
                ? count(shortlisted.data, sentActive.length)
                : t.key === 'nidnp'
                  ? count(dnp.data, sentDnp.length)
                  : undefined,
          }))}
          value={tab}
          onChange={setTab}
        />
      </Card>

      {tab === 'activity' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="space-y-4">
            {/* Disposing is the main work on a lead, so it comes first; follow-up dates are set there. */}
            <StatusPanel key={`s${l.status.id}${version}`} lead={l} onChanged={changed} />
            <Timeline key={`t${version}`} lead={l} />
          </div>
          <div className="space-y-4">
            <Panel title="Details">
              <dl className="-my-2 divide-y divide-line">
                {l.source && <Row label="Source">{l.source.name}</Row>}
                <Row label="Study mode">
                  {l.studyMode ? l.studyMode[0]!.toUpperCase() + l.studyMode.slice(1) : ''}
                </Row>
                <Row label="Expected closure">{fmtDate(l.expectedClosureOn)}</Row>
                <Row label="Next follow-up">
                  {l.nextFollowupAt
                    ? `${fmtDateTime(l.nextFollowupAt)} (${fromNow(l.nextFollowupAt)})`
                    : ''}
                </Row>
                <Row label="First called">{l.firstCalledAt ? fromNow(l.firstCalledAt) : ''}</Row>
                <Row label="Added">{`${fmtDate(l.createdAt)}${l.createdBy ? ` by ${l.createdBy}` : ''}`}</Row>
                {l.extraPhones.map((p) => (
                  <Row key={p.phone} label={p.label[0]!.toUpperCase() + p.label.slice(1)}>
                    {fmtPhone(p.phone)}
                  </Row>
                ))}
              </dl>
              {l.interestNote && (
                <p className="mt-3 rounded-md bg-head px-3 py-2 text-xs text-muted">
                  {l.interestNote}
                </p>
              )}
            </Panel>
            <AssignPanel lead={l} onChanged={changed} />
            <PartnerPanel lead={l} onChanged={submissions.reload} />
            <CustomFieldsPanel lead={l} />
          </div>
        </div>
      )}
      {tab === 'profile' && <ProfileTab lead={l} />}
      {tab === 'recommended' && <RecommendedTab key={version} lead={l} onChanged={changed} />}
      {tab === 'shortlisted' && (
        <ShortlistTab
          key={`a${version}`}
          lead={l}
          view="active"
          onChanged={changed}
          empty="No college shortlisted yet"
          also={sentCards(sentActive)}
        />
      )}
      {tab === 'nidnp' && (
        <ShortlistTab
          key={`n${version}`}
          lead={l}
          view="ni_dnp"
          onChanged={changed}
          empty="No college marked DNP"
          also={sentCards(sentDnp)}
        />
      )}
      {tab === 'documents' && <DocumentsTab key={`d${version}`} lead={l} />}
      {tab === 'reconciled' && (
        <ShortlistTab
          key={`r${version}`}
          lead={l}
          view="reconciled"
          onChanged={changed}
          empty="No reconciled colleges yet"
        />
      )}
      {tab === 'calls' && <CallsTab key={`c${version}`} lead={l} onChanged={changed} />}
    </>
  );
}

export default function LeadPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <Workspace />
    </Suspense>
  );
}
