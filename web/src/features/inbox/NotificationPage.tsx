import InboxPage from '../../components/InboxPage.jsx';
import type { usePushInbox } from './usePushInbox.js';

interface Inputs {
  pushInbox: Pick<ReturnType<typeof usePushInbox>,
    'notifInboxOpen' | 'notifDetailId' | 'notifItems' | 'readIds' | 'openNotifDetail'
    | 'closeNotifDetail' | 'closeNotifInbox' | 'deleteNotifItem' | 'notifDeletingId'
    | 'notifError' | 'setNotifRetrySeq' | 'markAllNotifRead' | 'notifUnreadCount'
  >;
}

export function NotificationPage({ pushInbox }: Inputs) {
  const { notifInboxOpen, notifDetailId, notifItems, readIds, openNotifDetail, closeNotifDetail,
    closeNotifInbox, deleteNotifItem, notifDeletingId, notifError, setNotifRetrySeq, markAllNotifRead,
    notifUnreadCount } = pushInbox;

  return (<>
      <InboxPage
        open={notifInboxOpen}
        detailId={notifDetailId}
        items={notifItems}
        readIds={readIds}
        onOpenDetail={openNotifDetail}
        onCloseDetail={closeNotifDetail}
        onClose={closeNotifInbox}
        onDelete={deleteNotifItem}
        deletingId={notifDeletingId}
        error={notifError}
        onRetry={() => setNotifRetrySeq((n) => n + 1)}
        onMarkAllRead={markAllNotifRead}
        unreadCount={notifUnreadCount}
      />
    </>);
}
