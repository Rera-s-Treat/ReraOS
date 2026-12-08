'use client';

import React from 'react';

export interface PaidEventValues {
  isPaid: boolean;
  ticketPrice: string;
  holdDays: string;
  paymentInstructions: string;
}

export const emptyPaidEventValues: PaidEventValues = {
  isPaid: false,
  ticketPrice: '',
  holdDays: '7',
  paymentInstructions: '',
};

/** Converts the form values into the API payload fields. */
export function paidEventPayload(values: PaidEventValues) {
  return {
    isPaid: values.isPaid,
    ticketPrice: values.isPaid && values.ticketPrice.trim() ? Number(values.ticketPrice) : undefined,
    holdDays: values.holdDays.trim() ? Number(values.holdDays) : undefined,
    paymentInstructions: values.paymentInstructions.trim() || undefined,
  };
}

/** Returns an error message, or '' if the paid-event settings are valid. */
export function validatePaidEvent(values: PaidEventValues): string {
  if (!values.isPaid) return '';
  if (!(Number(values.ticketPrice) > 0)) return 'Enter a ticket price for a paid event';
  const holdDays = Number(values.holdDays);
  if (!Number.isInteger(holdDays) || holdDays < 1 || holdDays > 30) {
    return 'Unpaid hold must be a whole number of days between 1 and 30';
  }
  return '';
}

/** Free / paid toggle, ticket price, hold length and payment details. */
export function PaidEventFields({
  values,
  onChange,
}: {
  values: PaidEventValues;
  onChange: (changes: Partial<PaidEventValues>) => void;
}) {
  return (
    <div style={boxStyle}>
      <div style={toggleRowStyle}>
        <span style={{ fontWeight: 600 }}>Admission</span>
        <label style={radioStyle}>
          <input
            type="radio"
            checked={!values.isPaid}
            onChange={() => onChange({ isPaid: false })}
          />
          Free
        </label>
        <label style={radioStyle}>
          <input
            type="radio"
            checked={values.isPaid}
            onChange={() => onChange({ isPaid: true })}
          />
          Paid
        </label>
      </div>

      {values.isPaid && (
        <>
          <div style={rowStyle}>
            <div style={fieldStyle}>
              <label>Ticket price per guest (₦)</label>
              <input
                type="number"
                min="1"
                value={values.ticketPrice}
                onChange={(e) => onChange({ ticketPrice: e.target.value })}
                placeholder="e.g. 10000"
                style={inputStyle}
              />
            </div>
            <div style={fieldStyle}>
              <label>Hold unpaid RSVPs for (days)</label>
              <input
                type="number"
                min="1"
                max="30"
                value={values.holdDays}
                onChange={(e) => onChange({ holdDays: e.target.value })}
                style={inputStyle}
              />
            </div>
          </div>
          <div style={fieldStyle}>
            <label>Payment details shown to guests</label>
            <textarea
              value={values.paymentInstructions}
              onChange={(e) => onChange({ paymentInstructions: e.target.value })}
              placeholder={'Bank: …\nAccount name: …\nAccount number: …\n(Leave blank to use your usual business account)'}
              style={{ ...inputStyle, minHeight: 96, resize: 'vertical' }}
            />
          </div>
          <p style={hintStyle}>
            Unpaid RSVPs keep their places for this many days (or until the event starts, if
            sooner). After that the places are released and the guest is told. Mark RSVPs as
            paid in the RSVP list below.
          </p>
        </>
      )}
    </div>
  );
}

const boxStyle: React.CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: 10,
  padding: 16,
  marginBottom: 16,
  background: '#fafafa',
};

const toggleRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 20,
  marginBottom: 4,
  fontSize: 14,
};

const radioStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  marginTop: 12,
};

const fieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  marginBottom: 12,
  flex: 1,
  minWidth: 200,
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '12px 14px',
  fontSize: 15,
  border: '1px solid #d1d5db',
  borderRadius: 8,
  outline: 'none',
  fontFamily: 'inherit',
  background: '#fff',
};

const hintStyle: React.CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: '#666',
  lineHeight: 1.5,
};
