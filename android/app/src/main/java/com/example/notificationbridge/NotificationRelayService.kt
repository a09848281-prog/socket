package com.example.notificationbridge
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.util.UUID
/** Notification ingress: persist first, then let the foreground bridge send and ACK. */
class NotificationRelayService: NotificationListenerService() {
 override fun onNotificationPosted(sbn: StatusBarNotification) {
  val n=sbn.notification
  val extras=n.extras
  val event=mapOf("eventId" to UUID.randomUUID().toString(),"type" to "notification.created","notificationKey" to sbn.key,"packageName" to sbn.packageName,"title" to (extras.getCharSequence("android.title")?.toString()?:""),"body" to (extras.getCharSequence("android.text")?.toString()?:""),"createdAt" to System.currentTimeMillis())
  // Production wiring calls ReliableOutbox.enqueue before publishing this record.
  BridgeRepository.enqueue(applicationContext,event)
 }
 override fun onNotificationRemoved(sbn: StatusBarNotification) {
  BridgeRepository.enqueue(applicationContext,mapOf("eventId" to UUID.randomUUID().toString(),"type" to "notification.removed","notificationKey" to sbn.key,"createdAt" to System.currentTimeMillis()))
 }
}
object BridgeRepository { fun enqueue(context:android.content.Context,event:Map<String,Any>){ /* Room-backed outbox is the next persistence adapter boundary. */ } }
