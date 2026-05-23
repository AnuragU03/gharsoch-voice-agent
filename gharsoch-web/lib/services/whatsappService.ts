import { ObjectId } from 'mongodb'
import { getCollection } from '@/lib/mongodb'
import type { SerializedLead } from './leadService'
import type { SerializedAppointment } from './appointmentService'
import type { SerializedUser } from './userService'
import type { WhatsappLog, WhatsappMode, WhatsappMessageType, WhatsappDeliveryStatus } from '@/models/WhatsappLog'
import twilio from 'twilio'

export interface SendWhatsappInput {
  lead_id: string
  broker_id: string
  call_id?: string
  message_type: WhatsappMessageType
  message_text: string
  language: 'en' | 'hi' | 'hinglish'
  to_phone: string
}

export interface SendWhatsappResult {
  ok: boolean
  log_id: string
  delivery_status: WhatsappDeliveryStatus
  twilio_sid?: string
  error?: string
}

export const whatsappService = {
  async sendWhatsapp(input: SendWhatsappInput): Promise<SendWhatsappResult> {
    const mode = (process.env.WHATSAPP_MODE as WhatsappMode) || 'dry_run'
    const logsCol = await getCollection('whatsapp_log')

    let delivery_status: WhatsappDeliveryStatus = 'dry_run'
    let twilio_sid: string | undefined
    let twilio_response_summary: string | undefined
    let error: string | undefined

    if (mode === 'twilio_sandbox' || mode === 'twilio_production') {
      try {
        const accountSid = process.env.TWILIO_ACCOUNT_SID
        const authToken = process.env.TWILIO_AUTH_TOKEN
        
        if (!accountSid || !authToken) {
          throw new Error('Twilio credentials missing in env')
        }

        const client = twilio(accountSid, authToken)
        
        // For sandbox, you generally have a specific from number like 'whatsapp:+14155238886'
        // For production, you use your approved sender number. 
        // We'll read from env or fallback to standard sandbox format.
        const fromNumber = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886'
        const toNumber = input.to_phone.startsWith('whatsapp:') ? input.to_phone : `whatsapp:${input.to_phone.startsWith('+') ? input.to_phone : '+' + input.to_phone}`

        const message = await client.messages.create({
          body: input.message_text,
          from: fromNumber,
          to: toNumber,
        })

        twilio_sid = message.sid
        delivery_status = mode === 'twilio_sandbox' ? 'sandbox_sent' : 'production_sent'
        twilio_response_summary = message.status
      } catch (err: any) {
        error = err.message
        delivery_status = mode === 'twilio_sandbox' ? 'sandbox_failed' : 'production_failed'
      }
    }

    const logEntry: WhatsappLog = {
      lead_id: new ObjectId(input.lead_id),
      broker_id: input.broker_id,
      call_id: input.call_id ? new ObjectId(input.call_id) : null,
      message_type: input.message_type,
      message_text: input.message_text,
      language: input.language,
      mode_used: mode,
      delivery_status,
      twilio_sid,
      twilio_response_summary,
      error,
      is_deleted: false,
      created_at: new Date()
    }

    const result = await logsCol.insertOne(logEntry)

    return {
      ok: delivery_status === 'dry_run' || delivery_status === 'sandbox_sent' || delivery_status === 'production_sent',
      log_id: result.insertedId.toString(),
      delivery_status,
      twilio_sid,
      error
    }
  },

  renderAppointmentConfirmation(lead: SerializedLead, appointment: SerializedAppointment, broker: SerializedUser, lang: 'en' | 'hi' | 'hinglish' = 'en'): string {
    const time = new Date(appointment.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
    const date = new Date(appointment.scheduled_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', month: 'short', day: 'numeric' })
    const property = appointment.property_title || lead.property_type || 'the property'
    const brokerName = broker.name || 'Your Agent'
    
    if (lang === 'hi' || lang === 'hinglish') {
      return `Namaste ${lead.name},\n\nAapki appointment ${property} ke liye confirm ho gayi hai.\n📅 Date: ${date}\n🕒 Time: ${time}\n\nAgent ${brokerName} aapse connect karenge.\n\nThank you,\nGharSoch Team`
    }
    
    return `Hi ${lead.name},\n\nYour appointment for ${property} is confirmed.\n📅 Date: ${date}\n🕒 Time: ${time}\n\n${brokerName} will be assisting you.\n\nThanks,\nGharSoch Team`
  },

  renderPostCallFollowup(lead: SerializedLead, broker: SerializedUser, context?: string, lang: 'en' | 'hi' | 'hinglish' = 'en'): string {
    const brokerName = broker.name || 'Your Agent'
    
    if (lang === 'hi' || lang === 'hinglish') {
      return `Namaste ${lead.name},\n\nBaat karke acha laga. ${context ? context + '\n\n' : ''}Agar koi sawal ho toh is number par reply karein.\n\nRegards,\n${brokerName}`
    }

    return `Hi ${lead.name},\n\nGreat speaking with you. ${context ? context + '\n\n' : ''}Feel free to reply here if you have any questions.\n\nBest,\n${brokerName}`
  },

  renderReschedule(lead: SerializedLead, oldAppt: SerializedAppointment, newAppt: SerializedAppointment, lang: 'en' | 'hi' | 'hinglish' = 'en'): string {
    const newTime = new Date(newAppt.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
    const newDate = new Date(newAppt.scheduled_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', month: 'short', day: 'numeric' })
    
    if (lang === 'hi' || lang === 'hinglish') {
      return `Namaste ${lead.name},\n\nAapki appointment reschedule ho gayi hai.\nNayi details:\n📅 Date: ${newDate}\n🕒 Time: ${newTime}\n\nMilte hain!\nGharSoch Team`
    }

    return `Hi ${lead.name},\n\nYour appointment has been successfully rescheduled.\nNew Details:\n📅 Date: ${newDate}\n🕒 Time: ${newTime}\n\nSee you then!\nGharSoch Team`
  }
}
