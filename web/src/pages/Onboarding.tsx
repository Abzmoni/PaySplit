import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, patch, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { Alert, Button, Card, Loading, PageHeader, SelectField, StatusBadge, TextField } from '../components/ui';
import { KYC_LABEL } from '../lib/format';

const STEPS = ['Profile Basics', 'Identity Verification', 'Biometrics Liveness', 'Salary Date'];
const STEP_HINT = [
  'We’ll use this number for verification and messages about your account.',
  'Your BVN or NIN confirms who you are. We never store the full number.',
  'A quick selfie proves it’s really you and matches your ID photo.',
  'Tell us when you’re usually paid so we can remind you before payday.',
];

export function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

export function OnboardingPage() {
  const { data: me } = useMe();
  const kyc = useQuery({ queryKey: ['kyc'], queryFn: () => get('/kyc') });
  const [manualStep, setManualStep] = useState<number | null>(null);
  if (!me || kyc.isLoading) return <div className="page"><Loading /></div>;
  const k = kyc.data;
  const autoStep = !k?.profileComplete ? 0 : k.status === 'approved' ? 3 : k.verification?.identityStatus === 'passed' ? 2 : 1;
  const step = manualStep ?? autoStep;

  return (
    <div className="page">
      <PageHeader title="Complete KYC" />
      <div className="kyc">
        <aside className="kyc-aside">
          <div className="doc" aria-hidden>🪪</div>
          <ol className="kyc-steps" aria-label="Setup progress">
            {STEPS.map((s, i) => (
              <li key={s} className={i < step ? 'done' : i === step ? 'current' : ''} aria-current={i === step ? 'step' : undefined}>
                <span className="ck" aria-hidden>✓</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
          <p className="small" style={{ maxWidth: 260 }}>{STEP_HINT[step]}</p>
          <p className="tiny muted" style={{ maxWidth: 260 }}>Verification is required by law before money can move. You can still set up wallets, beneficiaries and draft rules meanwhile.</p>
        </aside>
        <div className="kyc-main">
          <div className="kyc-nav">
            <button className="link-btn" style={{ color: 'var(--muted)' }} disabled={step === 0} onClick={() => setManualStep(Math.max(0, step - 1))}>‹ Previous</button>
            {step < autoStep && <button className="link-btn" onClick={() => setManualStep(null)}>Skip step ›</button>}
          </div>
          <div className="kyc-body">
            {step === 0 && <ProfileStep onDone={() => { setManualStep(null); kyc.refetch(); }} />}
            {step === 1 && <IdentityStep kyc={k} onDone={() => kyc.refetch()} />}
            {step === 2 && <LivenessStep kyc={k} onDone={() => kyc.refetch()} />}
            {step === 3 && <SalaryDateStep />}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProfileStep({ onDone }: { onDone: () => void }) {
  const { data: me } = useMe();
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const [country, setCountry] = useState(me?.country ?? 'NG');
  const dial = meta?.countries.find((c) => c.code === country)?.dialCode ?? '+234';
  const [local, setLocal] = useState(me?.phone?.replace(/^\+\d{1,3}/, '') ?? '');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const countryInfo = meta?.countries.find((c) => c.code === country);
  return (
    <Card title="Profile Basics">
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const digits = local.replace(/\D/g, '').replace(/^0/, '');
            await patch('/me', { country, phone: `${dial}${digits}` });
            await qc.invalidateQueries({ queryKey: ['me'] });
            onDone();
          } catch (err) {
            setError(err as ApiError);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert tone="danger">{error.message}</Alert>}
        <SelectField label="Country of residence" required value={country} onChange={(e) => setCountry(e.target.value)} options={(meta?.countries ?? []).map((c) => ({ value: c.code, label: c.name }))} hint="This decides which identity checks apply to you." />
        {countryInfo && !countryInfo.kyc && <Alert tone="warning">Identity verification isn’t available in {countryInfo.name} yet. You can explore PaySplit, but money movement stays locked.</Alert>}
        <TextField label="Phone number" type="tel" inputMode="tel" autoComplete="tel-national" prefix={dial} style={{ paddingLeft: dial.length * 9 + 18 }} value={local} onChange={(e) => setLocal(e.target.value)} required hint="For example 0801 234 5678" />
        <Button type="submit" loading={busy}>Save and continue</Button>
      </form>
    </Card>
  );
}

function IdentityStep({ kyc, onDone }: { kyc: any; onDone: () => void }) {
  const [idType, setIdType] = useState<'bvn' | 'nin'>(kyc?.idTypes?.[0] ?? 'bvn');
  const [idNumber, setIdNumber] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  if (!kyc?.regionSupported) return <Alert tone="warning" title="Not available in your region">Identity verification isn’t available in your country yet.</Alert>;
  const v = kyc.verification;
  return (
    <Card title="Verify your identity">
      <div className="form">
        {v?.failureReason && kyc.status === 'action_required' && <Alert tone="warning" title="Action required">{v.failureReason}</Alert>}
        <div role="radiogroup" aria-label="ID type" className="choice-grid">
          {(['bvn', 'nin'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={idType === t} className="choice" onClick={() => setIdType(t)}>
              <span className="strong">{t === 'bvn' ? 'BVN' : 'NIN'}</span>
              <span className="small muted">{t === 'bvn' ? 'Bank Verification Number. Dial *565*0# to get it.' : 'National Identification Number from your NIN slip.'}</span>
            </button>
          ))}
        </div>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await post('/kyc/identity', { idType, idNumber });
              await qc.invalidateQueries({ queryKey: ['me'] });
              onDone();
            } catch (err) {
              setError(err as ApiError);
            } finally {
              setBusy(false);
            }
          }}
        >
          <TextField
            label={idType === 'bvn' ? 'BVN' : 'NIN'}
            inputMode="numeric"
            autoComplete="off"
            maxLength={11}
            value={idNumber}
            onChange={(e) => setIdNumber(e.target.value.replace(/\D/g, ''))}
            error={error?.message}
            hint={kyc.providerSimulated ? `Local simulator: use ${idType === 'bvn' ? '22222222222' : '70123456789'}.` : `Sandbox test ${idType.toUpperCase()}: ${idType === 'bvn' ? '22222222222' : '70123456789'}. We encrypt it and only keep the last 4 digits visible.`}
            required
          />
          <Button type="submit" loading={busy} disabled={idNumber.length !== 11}>Verify {idType.toUpperCase()}</Button>
        </form>
      </div>
    </Card>
  );
}

function LivenessStep({ kyc, onDone }: { kyc: any; onDone: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camera, setCamera] = useState<'idle' | 'on' | 'denied'>('idle');
  const [shot, setShot] = useState<string | null>(null);
  const [error, setError] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const v = kyc?.verification;

  const stop = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  useEffect(() => stop, []);

  const start = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      setCamera('on');
      setShot(null);
      requestAnimationFrame(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      });
    } catch {
      setCamera('denied');
    }
  };
  const capture = () => {
    const video = videoRef.current!;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 720 / video.videoWidth);
    canvas.width = video.videoWidth * scale;
    canvas.height = video.videoHeight * scale;
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    setShot(canvas.toDataURL('image/jpeg', 0.85));
    stop();
    setCamera('idle');
  };
  const fromFile = (file: File) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 720 / Math.max(img.width, img.height));
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      setShot(canvas.toDataURL('image/jpeg', 0.85));
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  };
  const submit = async () => {
    if (!shot) return;
    setBusy(true);
    setError('');
    try {
      const res = await post('/kyc/liveness', { image: shot.split(',')[1] });
      await qc.invalidateQueries();
      if (res.status !== 'approved') {
        setShot(null);
        setError(res.verification?.failureReason ?? 'Verification did not pass. Please try again.');
      }
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (kyc.status === 'rejected') {
    return <Alert tone="danger" title="Verification unsuccessful">We could not verify your identity after several attempts. Contact support to continue.</Alert>;
  }
  return (
    <Card title="Liveness check" action={<StatusBadge status={kyc.status} label={KYC_LABEL[kyc.status]} />}>
      <div className="form">
        <Alert tone="success">{v?.idType?.toUpperCase()} {v?.idMasked} found. One last step: a quick selfie to confirm it’s really you.</Alert>
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Face the camera in good, even light</li>
          <li>Remove glasses, hats and face coverings</li>
          <li>Keep your face inside the oval</li>
        </ul>
        {error && <Alert tone="warning">{error} {v && `${v.livenessAttemptsLeft} attempt(s) left.`}</Alert>}
        <div className="camera" aria-live="polite">
          {shot ? <img src={shot} alt="Your selfie preview" /> : camera === 'on' ? <video ref={videoRef} autoPlay playsInline muted aria-label="Camera preview" /> : <span className="small">{camera === 'denied' ? 'Camera access was blocked. Allow it in your browser, or upload a photo.' : 'Camera is off'}</span>}
          {camera === 'on' && !shot && <div className="oval" aria-hidden />}
        </div>
        <div className="row wrap">
          {!shot && camera !== 'on' && <Button onClick={start}>Start camera</Button>}
          {camera === 'on' && <Button onClick={capture}>Take selfie</Button>}
          {shot && <Button onClick={submit} loading={busy}>Submit selfie</Button>}
          {shot && <Button variant="secondary" onClick={() => { setShot(null); start(); }}>Retake</Button>}
          <label className="btn btn-ghost">
            Upload a photo instead
            <input type="file" accept="image/*" capture="user" className="sr-only" onChange={(e) => e.target.files?.[0] && fromFile(e.target.files[0])} />
          </label>
        </div>
        <p className="tiny muted">Your selfie is sent to our verification partner for this check only. We store the result, not the image.</p>
        <Button variant="ghost" onClick={() => nav('/dashboard')}>Finish later</Button>
      </div>
    </Card>
  );
}

function SalaryDateStep() {
  const { data: me } = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [day, setDay] = useState(String(me?.expectedSalaryDay ?? 25));
  const [busy, setBusy] = useState(false);
  return (
    <Card title="When do you usually get paid?">
      <div className="form">
        <Alert tone="success" title="You’re verified">We’re creating your dedicated salary account now. It will appear on your dashboard in a moment.</Alert>
        <SelectField label="Expected salary day" value={day} onChange={(e) => setDay(e.target.value)} options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `${ordinal(i + 1)} of the month` }))} hint="Only an estimate for reminders. Splits run when salary actually arrives, never just because the date came. If the day doesn’t exist in a month, we use the month’s last day." />
        <Button
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await patch('/me', { expectedSalaryDay: Number(day) }).finally(() => setBusy(false));
            await qc.invalidateQueries();
            nav('/dashboard');
          }}
        >
          Save and go to dashboard
        </Button>
      </div>
    </Card>
  );
}
