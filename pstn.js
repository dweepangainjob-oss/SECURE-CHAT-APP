/**
 * PSTN Service - Supports multiple providers including free mock mode
 * 
 * Modes:
 * - 'mock': Simulated PSTN (default, works offline, no external deps)
 * - 'twilio': Production Twilio (requires account + public webhook URL)
 * - 'vonage': Production Vonage (requires account + public webhook URL)
 * - 'sip': SIP.js + Asterisk/FreeSWITCH (requires SIP server)
 */

const EventEmitter = require('events');

class PSTNService extends EventEmitter {
  constructor() {
    super();
    this.provider = process.env.PSTN_PROVIDER || 'mock';
    this.mockCalls = new Map();
    this.mockRecordings = new Map();
    this.initialized = false;
    
    // Mock pricing per minute (USD)
    this.mockRates = {
      'US': 0.01, 'CA': 0.01, 'GB': 0.02, 'AU': 0.02,
      'DE': 0.02, 'FR': 0.02, 'IN': 0.01, 'CN': 0.03,
      'JP': 0.03, 'BR': 0.02, 'MX': 0.02, 'default': 0.05
    };
  }

  init() {
    if (this.initialized) return;
    
    if (this.provider === 'twilio') {
      this.initTwilio();
    } else if (this.provider === 'vonage') {
      this.initVonage();
    } else if (this.provider === 'sip') {
      this.initSIP();
    } else {
      // Mock mode - always available
      this.initialized = true;
      console.log('[PSTN] Running in MOCK mode - simulated calls only');
    }
  }

  initTwilio() {
    try {
      const twilio = require('twilio');
      if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
        this.twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
        this.initialized = true;
        console.log('[PSTN] Twilio provider initialized');
      } else {
        console.warn('[PSTN] Twilio credentials missing, falling back to mock');
        this.provider = 'mock';
        this.initialized = true;
      }
    } catch (e) {
      console.warn('[PSTN] Twilio not installed, falling back to mock');
      this.provider = 'mock';
      this.initialized = true;
    }
  }

  initVonage() {
    try {
      const Vonage = require('@vonage/server-sdk');
      if (process.env.VONAGE_API_KEY && process.env.VONAGE_API_SECRET) {
        this.vonageClient = new Vonage({
          apiKey: process.env.VONAGE_API_KEY,
          apiSecret: process.env.VONAGE_API_SECRET,
          applicationId: process.env.VONAGE_APPLICATION_ID,
          privateKey: process.env.VONAGE_PRIVATE_KEY_PATH
        });
        this.initialized = true;
        console.log('[PSTN] Vonage provider initialized');
      } else {
        console.warn('[PSTN] Vonage credentials missing, falling back to mock');
        this.provider = 'mock';
        this.initialized = true;
      }
    } catch (e) {
      console.warn('[PSTN] Vonage not installed, falling back to mock');
      this.provider = 'mock';
      this.initialized = true;
    }
  }

  initSIP() {
    // SIP.js integration would go here
    // Requires a SIP server (Asterisk/FreeSWITCH/Kamailio)
    console.warn('[PSTN] SIP mode requires external SIP server, falling back to mock');
    this.provider = 'mock';
    this.initialized = true;
  }

  /**
   * Make an outbound PSTN call
   * In mock mode: simulates call locally, emits events for UI updates
   */
  async makeCall({ from, to, userId, webhookUrl, record = false }) {
    this.init();
    
    const callSid = this.generateCallSid();
    const estimatedCost = await this.getPricing(to);
    
    if (this.provider === 'mock') {
      return this.makeMockCall({ callSid, from, to, userId, record, estimatedCost });
    } else if (this.provider === 'twilio') {
      return this.makeTwilioCall({ from, to, userId, webhookUrl, record });
    } else if (this.provider === 'vonage') {
      return this.makeVonageCall({ from, to, userId, webhookUrl, record });
    }
    
    throw new Error(`Unsupported provider: ${this.provider}`);
  }

  /**
   * MOCK MODE: Simulate a PSTN call entirely in-memory
   * Emits realistic events: initiated → ringing → answered → completed
   */
  async makeMockCall({ callSid, from, to, userId, record, estimatedCost }) {
    const call = {
      callSid,
      from,
      to,
      userId,
      direction: 'outbound',
      status: 'initiated',
      startTime: new Date(),
      duration: 0,
      cost: 0,
      estimatedCost,
      record,
      recordingUrl: null
    };
    
    this.mockCalls.set(callSid, call);
    
    // Simulate call progression
    setTimeout(() => this.updateMockCallStatus(callSid, 'ringing'), 500);
    setTimeout(() => this.updateMockCallStatus(callSid, 'answered'), 3000);
    
    // Auto-hangup after 30 seconds if not manually ended
    call.autoHangupTimer = setTimeout(() => {
      this.hangupCall(callSid);
    }, 30000);
    
    // Generate mock recording if requested
    if (record) {
      setTimeout(() => {
        call.recordingUrl = `/api/pstn/mock/recording/${callSid}.wav`;
        this.mockRecordings.set(callSid, {
          url: call.recordingUrl,
          duration: call.duration,
          format: 'wav'
        });
        this.emit('recording', { callSid, recordingUrl: call.recordingUrl });
      }, 5000);
    }
    
    this.emit('callCreated', call);
    
    return {
      callSid,
      status: 'initiated',
      direction: 'outbound',
      from,
      to,
      estimatedCost
    };
  }

  updateMockCallStatus(callSid, status) {
    const call = this.mockCalls.get(callSid);
    if (!call) return;
    
    const previousStatus = call.status;
    call.status = status;
    
    if (status === 'answered') {
      call.answeredAt = new Date();
      call.cost = call.estimatedCost; // Charge on answer
    }
    
    if (status === 'completed' || status === 'failed' || status === 'busy' || status === 'no-answer') {
      call.endedAt = new Date();
      if (call.answeredAt) {
        call.duration = Math.floor((call.endedAt - call.answeredAt) / 1000);
        // Recalculate cost based on actual duration
        call.cost = (call.duration / 60) * call.estimatedCost;
      }
      if (call.autoHangupTimer) clearTimeout(call.autoHangupTimer);
    }
    
    this.emit('statusUpdate', { callSid, status, previousStatus, call });
    this.mockCalls.set(callSid, call);
  }

  async hangupCall(callSid) {
    this.init();
    
    if (this.provider === 'mock') {
      const call = this.mockCalls.get(callSid);
      if (call) {
        this.updateMockCallStatus(callSid, 'completed');
        this.emit('callEnded', call);
        return { success: true };
      }
      return { success: false, error: 'Call not found' };
    } else if (this.provider === 'twilio' && this.twilioClient) {
      return this.twilioClient.calls(callSid).update({ status: 'completed' });
    } else if (this.provider === 'vonage' && this.vonageClient) {
      return this.vonageClient.calls.update(callSid, { action: 'hangup' });
    }
    throw new Error('Provider not initialized');
  }

  async getCallDetails(callSid) {
    this.init();
    
    if (this.provider === 'mock') {
      const call = this.mockCalls.get(callSid);
      if (!call) return null;
      return {
        callSid: call.callSid,
        status: call.status,
        duration: call.duration,
        cost: call.cost,
        currency: 'USD',
        direction: call.direction,
        from: call.from,
        to: call.to,
        startTime: call.startTime,
        endTime: call.endedAt,
        recordingUrl: call.recordingUrl
      };
    } else if (this.provider === 'twilio' && this.twilioClient) {
      const call = await this.twilioClient.calls(callSid).fetch();
      return {
        callSid: call.sid,
        status: call.status,
        duration: call.duration,
        cost: call.price ? parseFloat(call.price) : 0,
        currency: call.price_unit || 'USD',
        direction: call.direction,
        from: call.from,
        to: call.to,
        startTime: call.start_time,
        endTime: call.end_time
      };
    } else if (this.provider === 'vonage' && this.vonageClient) {
      const call = await this.vonageClient.calls.get(callSid);
      return {
        callSid: call.uuid,
        status: call.status,
        duration: call.duration,
        cost: call.price || 0,
        direction: call.direction,
        from: call.from.number,
        to: call.to[0].number
      };
    }
    return null;
  }

  async getRecordingUrl(callSid) {
    if (this.provider === 'mock') {
      const recording = this.mockRecordings.get(callSid);
      return recording?.url || null;
    } else if (this.provider === 'twilio' && this.twilioClient) {
      const recordings = await this.twilioClient.recordings.list({ callSid, limit: 1 });
      if (recordings.length > 0) {
        return `https://api.twilio.com${recordings[0].uri.replace('.json', '.mp3')}`;
      }
    }
    return null;
  }

  async getPricing(toNumber) {
    if (this.provider === 'mock') {
      const countryCode = this.extractCountryCode(toNumber);
      return this.mockRates[countryCode] || this.mockRates.default;
    } else if (this.provider === 'twilio' && this.twilioClient) {
      try {
        const pricing = await this.twilioClient.pricing.v1.voice.countries(
          this.extractCountryCode(toNumber)
        ).fetch();
        return pricing.outbound_call_prices[0]?.current_price || 0.01;
      } catch {
        return 0.01;
      }
    }
    return 0.01;
  }

  extractCountryCode(number) {
    const cleaned = number.replace(/\D/g, '');
    if (cleaned.startsWith('1') && cleaned.length === 11) return 'US';
    if (cleaned.startsWith('44')) return 'GB';
    if (cleaned.startsWith('91')) return 'IN';
    if (cleaned.startsWith('86')) return 'CN';
    if (cleaned.startsWith('81') && cleaned.length >= 10) return 'JP';
    if (cleaned.startsWith('49')) return 'DE';
    if (cleaned.startsWith('33')) return 'FR';
    if (cleaned.startsWith('61')) return 'AU';
    if (cleaned.startsWith('55')) return 'BR';
    if (cleaned.startsWith('52')) return 'MX';
    return 'US';
  }

  generateCallSid() {
    return 'CA' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
  }

  // TwiML/VoiceResponse for mock webhook
  generateVoiceResponse(message, hangup = false) {
    if (this.provider === 'twilio') {
      try {
        const twilio = require('twilio');
        const twiml = new twilio.twiml.VoiceResponse();
        if (message) twiml.say({ voice: 'alice', language: 'en-US' }, message);
        if (hangup) twiml.hangup();
        return twiml.toString();
      } catch { }
    }
    // Mock XML response
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  ${message ? `<Say voice="alice" language="en-US">${this.escapeXml(message)}</Say>` : ''}
  ${hangup ? '<Hangup/>' : ''}
</Response>`;
  }

  escapeXml(str) {
    return str.replace(/&/g, '&')
              .replace(/</g, '<')
              .replace(/>/g, '>')
              .replace(/"/g, '"')
              .replace(/'/g, '&apos;');
  }

  // Get all mock calls (for admin/debugging)
  getAllMockCalls() {
    return Array.from(this.mockCalls.values());
  }

  // Clear mock data (for testing)
  clearMockCalls() {
    this.mockCalls.clear();
    this.mockRecordings.clear();
  }
}

module.exports = new PSTNService();