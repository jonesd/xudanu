use std::collections::HashSet;
use std::time::{Duration, Instant};

use ed25519_dalek::SigningKey;

use crate::edition::BeId;

use super::keymaster::KeyMaster;
use super::lock::Lock;

const DEFAULT_SESSION_TIMEOUT: Duration = Duration::from_secs(3600);

/// FR-182: the absolute session TTL — 1h by default, tunable with
/// XUDANU_SESSION_TTL_SECS (testing, tight deployments; the default
/// is unchanged). Set once at creation and never extended: the
/// backstop against abandoned-but-alive sessions — the zombie pruner
/// handles disconnected ones, and clients that want longer
/// connections reconnect (the relay does, FR-182).
fn session_ttl() -> Duration {
    std::env::var("XUDANU_SESSION_TTL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(DEFAULT_SESSION_TIMEOUT)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct SessionId(pub u64);

impl SessionId {
    pub fn new(id: u64) -> Self {
        SessionId(id)
    }

    pub fn as_u64(&self) -> u64 {
        self.0
    }
}

impl std::fmt::Display for SessionId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "session:{}", self.0)
    }
}

pub struct Session {
    id: SessionId,
    key_master: Option<KeyMaster>,
    _connect_time: Instant,
    last_seen: Instant,
    initial_login: Option<BeId>,
    active: bool,
    pub(crate) ended_at: Option<Instant>,
    pending_lock: Option<Box<dyn Lock>>,
    pending_lock_club: Option<BeId>,
    expires_at: Option<Instant>,
    club_signing_key: Option<SigningKey>,
    /// FR-61 #1: the author-type for all content created through
    /// this session. Agents set this after connecting; humans stay
    /// the default. Rides into every ElementProvenance stamp.
    author_type: crate::edition::provenance::AuthorType,
    /// FR-61 #1: optional model identifier when author_type is Llm.
    llm_model: Option<String>,
    /// Regions Phase 1: the club whose region this session operates
    /// in. None = global (admin/all works). Set via wire op.
    region: Option<BeId>,
}

impl Session {
    pub fn new(id: SessionId) -> Self {
        Session {
            id,
            key_master: None,
            _connect_time: Instant::now(),
            last_seen: Instant::now(),
            initial_login: None,
            active: true,
            ended_at: None,
            pending_lock: None,
            pending_lock_club: None,
            expires_at: Some(Instant::now() + session_ttl()),
            club_signing_key: None,
            author_type: crate::edition::provenance::AuthorType::Human,
            llm_model: None,
            region: None,
        }
    }

    /// Regions Phase 1: set the session's region context.
    pub fn set_region(&mut self, region: Option<BeId>) {
        self.region = region;
    }

    pub fn region(&self) -> Option<BeId> {
        self.region
    }

    /// FR-61 #1: tag this session's author type (agent identity).
    pub fn set_author_type(
        &mut self,
        author_type: crate::edition::provenance::AuthorType,
        llm_model: Option<String>,
    ) {
        self.author_type = author_type;
        self.llm_model = llm_model;
    }

    pub fn author_type(&self) -> crate::edition::provenance::AuthorType {
        self.author_type
    }

    pub fn llm_model(&self) -> Option<&str> {
        self.llm_model.as_deref()
    }

    pub fn new_with_timeout(id: SessionId, timeout: Duration) -> Self {
        Session {
            expires_at: Some(Instant::now() + timeout),
            ..Session::new(id)
        }
    }

    pub fn id(&self) -> SessionId {
        self.id
    }

    pub fn is_connected(&self) -> bool {
        self.active
    }

    pub fn is_expired(&self) -> bool {
        self.expires_at.map(|t| Instant::now() > t).unwrap_or(false)
    }

    pub fn is_valid(&self) -> bool {
        self.active && !self.is_expired()
    }

    pub fn end(&mut self) {
        self.active = false;
        self.ended_at = Some(Instant::now());
        self.club_signing_key = None;
    }

    pub fn ended_at(&self) -> Option<Instant> {
        self.ended_at
    }

    pub fn touch(&mut self) {
        self.last_seen = Instant::now();
    }

    pub fn last_seen(&self) -> Instant {
        self.last_seen
    }

    pub fn _connect_time(&self) -> Instant {
        self._connect_time
    }

    pub fn initial_login(&self) -> Option<BeId> {
        self.initial_login
    }

    pub fn is_logged_in(&self) -> bool {
        self.key_master.is_some()
    }

    pub fn _key_master(&self) -> Option<&KeyMaster> {
        self.key_master.as_ref()
    }

    pub fn _key_master_mut(&mut self) -> Option<&mut KeyMaster> {
        self.key_master.as_mut()
    }

    pub fn set_key_master(&mut self, km: KeyMaster) {
        if self.key_master.is_none() {
            let authority = km.login_authority();
            self.initial_login = authority.iter().next().copied();
        }
        self.key_master = Some(km);
    }

    pub fn incorporate_authority(&mut self, other: &KeyMaster) {
        if let Some(ref mut km) = self.key_master {
            km.incorporate(other);
        }
    }

    pub fn _clear_key_master(&mut self) {
        self.key_master = None;
    }

    pub fn has_authority(&self, club_id: BeId) -> bool {
        self.key_master
            .as_ref()
            .map(|km| km.has_authority(club_id))
            .unwrap_or(false)
    }

    pub fn authority_clubs(&self) -> HashSet<BeId> {
        self.key_master
            .as_ref()
            .map(|km| km.actual_authority())
            .unwrap_or_default()
    }

    pub fn set_pending_lock(&mut self, lock: Box<dyn Lock>, club_id: BeId) {
        self.pending_lock = Some(lock);
        self.pending_lock_club = Some(club_id);
    }

    pub fn take_pending_lock(&mut self) -> Option<(Box<dyn Lock>, BeId)> {
        let club = self.pending_lock_club.take();
        self.pending_lock.take().zip(club)
    }

    pub fn pending_lock_club(&self) -> Option<BeId> {
        self.pending_lock_club
    }

    pub fn club_signing_key(&self) -> Option<&SigningKey> {
        self.club_signing_key.as_ref()
    }

    pub fn set_club_signing_key(&mut self, key: Option<SigningKey>) {
        self.club_signing_key = key;
    }

    pub fn club_verifying_key(&self) -> Option<ed25519_dalek::VerifyingKey> {
        self.club_signing_key.as_ref().map(|k| k.verifying_key())
    }
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("id", &self.id)
            .field("active", &self.active)
            .field("expired", &self.is_expired())
            .field("initial_login", &self.initial_login)
            .field("is_logged_in", &self.is_logged_in())
            .field("pending_lock_club", &self.pending_lock_club)
            .finish()
    }
}
