import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useAuth } from '@/providers/AuthProvider';
import { supabase } from '@/lib/supabase';

const REVIEWER_USER_ID = 'a7ef1912-24ed-473f-8b27-dca5045c6a4d';

type ReviewDecision = 'approved' | 'rejected';

export default function RefundReviewTestScreen() {
  const { user, isLoading } = useAuth();

  const [refundRequestId, setRefundRequestId] = useState('');
  const [expectedVersion, setExpectedVersion] = useState('1');
  const [decisionReason, setDecisionReason] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (isLoading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
        <Text style={styles.text}>Checking authentication...</Text>
      </View>
    );
  }

  if (!__DEV__ || user?.id !== REVIEWER_USER_ID) {
    return (
      <View style={styles.center}>
        <Text style={styles.heading}>Access restricted</Text>
        <Text style={styles.text}>
          This development test screen is not available for this account.
        </Text>
      </View>
    );
  }

  const submitDecision = async (decision: ReviewDecision) => {
    const trimmedRefundRequestId = refundRequestId.trim();
    const version = Number(expectedVersion);

    setResult(null);
    setErrorMessage(null);

    if (!trimmedRefundRequestId) {
      setErrorMessage('Enter a refund request ID.');
      return;
    }

    if (!Number.isInteger(version) || version < 1) {
      setErrorMessage('Enter a valid status version.');
      return;
    }

    const trimmedReason = decisionReason.trim();

    if (decision === 'rejected' && !trimmedReason) {
      setErrorMessage('A reason is required to reject a refund.');
      return;
    }

    setIsSubmitting(true);

    try {
      const { data, error } = await supabase.rpc(
        'review_booking_refund_request',
        {
          p_refund_request_id: trimmedRefundRequestId,
          p_decision: decision,
          p_decision_reason: decision === 'rejected' ? trimmedReason : null,
          p_expected_status_version: version,
        },
      );

      if (error) {
        setErrorMessage(`${error.code ?? 'RPC_ERROR'}: ${error.message}`);
        return;
      }

      setResult(JSON.stringify(data, null, 2));
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unexpected error occurred.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.heading}>Refund reviewer test</Text>

      <Text style={styles.text}>
        Development-only test using the authenticated TRAINR session.
      </Text>

      <Text style={styles.label}>Refund request ID</Text>
      <TextInput
        value={refundRequestId}
        onChangeText={setRefundRequestId}
        autoCapitalize="none"
        style={styles.input}
        placeholder="Refund request UUID"
      />

      <Text style={styles.label}>Expected status version</Text>
      <TextInput
        value={expectedVersion}
        onChangeText={setExpectedVersion}
        keyboardType="number-pad"
        style={styles.input}
        placeholder="1"
      />

      <Text style={styles.label}>Rejection reason</Text>
      <TextInput
        value={decisionReason}
        onChangeText={setDecisionReason}
        style={[styles.input, styles.reasonInput]}
        multiline
        maxLength={1000}
        placeholder="Required only when rejecting"
        textAlignVertical="top"
      />

      <Pressable
        disabled={isSubmitting}
        onPress={() => void submitDecision('approved')}
        style={[styles.button, styles.approveButton, isSubmitting && styles.disabled]}
      >
        <Text style={styles.buttonText}>
          {isSubmitting ? 'Submitting...' : 'Approve refund'}
        </Text>
      </Pressable>

      <Pressable
        disabled={isSubmitting}
        onPress={() => void submitDecision('rejected')}
        style={[styles.button, styles.rejectButton, isSubmitting && styles.disabled]}
      >
        <Text style={styles.buttonText}>
          {isSubmitting ? 'Submitting...' : 'Reject refund'}
        </Text>
      </Pressable>

      {isSubmitting && <ActivityIndicator style={styles.loader} />}

      {errorMessage && (
        <View style={styles.message}>
          <Text style={styles.errorTitle}>Request failed</Text>
          <Text style={styles.text}>{errorMessage}</Text>
        </View>
      )}

      {result && (
        <View style={styles.message}>
          <Text style={styles.successTitle}>RPC response</Text>
          <Text selectable style={styles.result}>
            {result}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    padding: 24,
    paddingTop: 60,
    backgroundColor: '#FFFFFF',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#FFFFFF',
  },
  heading: {
    fontSize: 24,
    fontWeight: '700',
    color: '#0B0B0B',
    marginBottom: 12,
  },
  text: {
    fontSize: 14,
    color: '#444444',
    lineHeight: 21,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0B0B0B',
    marginTop: 22,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    padding: 13,
    fontSize: 14,
    color: '#0B0B0B',
  },
  reasonInput: {
    minHeight: 100,
  },
  button: {
    minHeight: 50,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
  },
  approveButton: {
    backgroundColor: '#15803D',
  },
  rejectButton: {
    backgroundColor: '#B91C1C',
  },
  disabled: {
    opacity: 0.5,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  loader: {
    marginTop: 16,
  },
  message: {
    marginTop: 24,
    padding: 16,
    borderRadius: 10,
    backgroundColor: '#F3F4F6',
  },
  errorTitle: {
    color: '#B91C1C',
    fontWeight: '700',
    marginBottom: 8,
  },
  successTitle: {
    color: '#15803D',
    fontWeight: '700',
    marginBottom: 8,
  },
  result: {
    color: '#111827',
    fontSize: 12,
    lineHeight: 18,
  },
});
