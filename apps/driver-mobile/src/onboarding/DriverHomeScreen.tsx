import { ApiError } from '@taskerrr/api-client';
import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Field,
  Hint,
  Screen,
  Title,
  useSession,
  useUnreadNotifications,
} from '@taskerrr/mobile-shared';
import {
  REQUIRED_DRIVER_DOCUMENTS,
  REQUIRED_VEHICLE_DOCUMENTS,
  type DocumentType,
  type DriverProfile,
} from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DOCUMENT_LABELS, STATUS_LABELS } from './documents.ts';
import { DriverConsole } from './DriverConsole.tsx';

export const DRIVER_ME_KEY = ['driver-me'];

function ApplyForm({ onApplied }: { onApplied: () => Promise<void> }) {
  const { authed, reload } = useSession();
  const [licence, setLicence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await authed((api) => api.applyToDrive(licence));
      await reload(); // picks up the new DRIVER role
      await onApplied();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Hint>Drive with Taskerrr. Start with your driving licence number.</Hint>
      <Field
        label="Driving licence number"
        autoCapitalize="characters"
        placeholder="MH01 20110012345"
        value={licence}
        onChangeText={setLicence}
      />
      <ErrorText message={error} />
      <Button title="Apply to drive" busy={busy} onPress={apply} />
    </>
  );
}

function DocumentRow({
  profile,
  type,
  vehicleId,
}: {
  profile: DriverProfile;
  type: DocumentType;
  vehicleId?: string;
}) {
  const doc = profile.documents.find(
    (d) => d.documentType === type && d.vehicleId === (vehicleId ?? null),
  );
  const status = doc?.verificationStatus ?? 'MISSING';
  const canUpload = status !== 'APPROVED';
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{DOCUMENT_LABELS[type]}</Text>
        <Text
          style={[
            styles.rowSub,
            status === 'REJECTED' || status === 'EXPIRED' ? { color: colors.danger } : null,
          ]}
        >
          {STATUS_LABELS[status]}
          {doc?.rejectionReason ? ` — ${doc.rejectionReason}` : ''}
        </Text>
      </View>
      {canUpload ? (
        <Button
          title={status === 'MISSING' ? 'Upload' : 'Replace'}
          kind="plain"
          onPress={() =>
            router.push({
              pathname: '/document',
              params: { type, ...(vehicleId ? { vehicleId } : {}) },
            })
          }
        />
      ) : null}
    </View>
  );
}

export function DriverHomeScreen() {
  const { authed, logout } = useSession();
  const queryClient = useQueryClient();
  const unread = useUnreadNotifications('DRIVER');
  const profile = useQuery({
    queryKey: DRIVER_ME_KEY,
    queryFn: async () => {
      try {
        return await authed((api) => api.driverMe());
      } catch (e) {
        // 404 / 403 before applying (403 = token without the DRIVER role yet).
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null;
        throw e;
      }
    },
    retry: 2,
  });

  const p = profile.data;
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
      <Screen>
        <Title>{p && p.onlineBlockers.length === 0 ? 'Taskerrr Driver' : 'Driver sign-up'}</Title>
        {profile.isPending ? <ActivityIndicator /> : null}
        <ErrorText message={profile.error ? errorMessage(profile.error) : null} />

        {p === null ? (
          <ApplyForm onApplied={() => queryClient.invalidateQueries({ queryKey: DRIVER_ME_KEY })} />
        ) : null}

        {p && p.onlineBlockers.length === 0 ? <DriverConsole profile={p} /> : null}

        {p && p.onlineBlockers.length > 0 ? (
          <>
            <View
              style={[
                styles.banner,
                p.verificationStatus === 'REJECTED' && styles.bannerBad,
                p.onlineBlockers.length === 0 && styles.bannerGood,
              ]}
            >
              <Text style={styles.bannerText}>
                {p.onlineBlockers.length === 0
                  ? "You're approved. Going online arrives in Phase 4."
                  : p.verificationStatus === 'REJECTED'
                    ? `Not approved: ${p.rejectionReason ?? ''}. Fix the items below and upload again.`
                    : 'Complete the items below. Our team reviews them, usually within a day.'}
              </Text>
            </View>

            <Text style={styles.section}>Your documents</Text>
            {REQUIRED_DRIVER_DOCUMENTS.map((type) => (
              <DocumentRow key={type} profile={p} type={type} />
            ))}

            <Text style={styles.section}>Vehicles</Text>
            {p.vehicles.length === 0 ? <Hint>Add the vehicle you will drive.</Hint> : null}
            {p.vehicles.map((v) => (
              <View key={v.id} style={styles.vehicle}>
                <Text style={styles.rowTitle}>
                  {v.vehicleType.name} · {v.registrationNumber}
                </Text>
                <Text style={styles.rowSub}>
                  {v.brand} {v.model}, {v.color} — {STATUS_LABELS[v.verificationStatus]}
                  {v.rejectionReason ? ` — ${v.rejectionReason}` : ''}
                </Text>
                {REQUIRED_VEHICLE_DOCUMENTS.map((type) => (
                  <DocumentRow key={type} profile={p} type={type} vehicleId={v.id} />
                ))}
              </View>
            ))}
            <Button
              title="Add a vehicle"
              kind="plain"
              onPress={() => router.push('/add-vehicle')}
            />
          </>
        ) : null}

        <View style={{ marginTop: 'auto', gap: 4 }}>
          {p?.verificationStatus === 'APPROVED' ? (
            <>
              <Button title="Earnings" kind="plain" onPress={() => router.push('/earnings')} />
              <Button title="Your trips" kind="plain" onPress={() => router.push('/trips')} />
              <Button
                title={unread > 0 ? `Notifications (${unread})` : 'Notifications'}
                kind="plain"
                onPress={() => router.push('/notifications')}
              />
            </>
          ) : null}
          <Button title="Edit profile" kind="plain" onPress={() => router.push('/profile')} />
          <Button title="Help" kind="plain" onPress={() => router.push('/help')} />
          <Button
            title="Emergency contacts"
            kind="plain"
            onPress={() => router.push('/emergency-contacts')}
          />
          <Button
            title="Log out"
            kind="plain"
            onPress={() => void logout().then(() => router.replace('/login'))}
          />
        </View>
      </Screen>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  rowTitle: { fontSize: 16, fontWeight: '600', color: colors.ink },
  rowSub: { fontSize: 14, color: colors.muted },
  vehicle: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 12, gap: 4 },
  banner: { backgroundColor: colors.noticeBg, borderRadius: 10, padding: 12 },
  bannerBad: { backgroundColor: colors.dangerBg },
  bannerGood: { backgroundColor: colors.successBg },
  bannerText: { fontSize: 15, color: colors.ink },
});
