import api from '@/services/api';

export async function startGoogleIdentityLink() {
  const { data } = await api.post<{ continuationUrl: string; linkTicket: string }>('/me/google-identity/link');
  if (!data.continuationUrl || !data.linkTicket) {
    throw new Error('Google account linking is not available');
  }

  // Navigate through the backend so it can set the SameSite OAuth nonce cookie.
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = data.continuationUrl;
  form.hidden = true;
  const ticket = document.createElement('input');
  ticket.type = 'hidden';
  ticket.name = 'linkTicket';
  ticket.value = data.linkTicket;
  form.append(ticket);
  document.body.append(form);
  try {
    form.submit();
  } finally {
    form.remove();
  }
}
