export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      admin_audit_log: {
        Row: {
          actor_id: string | null
          created_at: string
          event_type: Database["public"]["Enums"]["audit_event"]
          id: string
          metadata: Json
          target_email: string | null
          target_user_id: string | null
        }
        Insert: {
          actor_id?: string | null
          created_at?: string
          event_type: Database["public"]["Enums"]["audit_event"]
          id?: string
          metadata?: Json
          target_email?: string | null
          target_user_id?: string | null
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          event_type?: Database["public"]["Enums"]["audit_event"]
          id?: string
          metadata?: Json
          target_email?: string | null
          target_user_id?: string | null
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string
          value: string
        }
        Insert: {
          key: string
          updated_at?: string
          value: string
        }
        Update: {
          key?: string
          updated_at?: string
          value?: string
        }
        Relationships: []
      }
      coach_applications: {
        Row: {
          created_at: string
          email: string
          full_name: string
          id: string
          notes: string | null
          phone: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: Database["public"]["Enums"]["coach_application_status"]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          email: string
          full_name: string
          id?: string
          notes?: string | null
          phone?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["coach_application_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          notes?: string | null
          phone?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["coach_application_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      coach_invites: {
        Row: {
          accepted_at: string | null
          can_manage_students: boolean
          can_manage_training: boolean
          company_id: string | null
          created_at: string
          email: string
          expires_at: string
          full_name: string
          id: string
          invited_by: string | null
          status: Database["public"]["Enums"]["invite_status"]
          token: string
          updated_at: string
        }
        Insert: {
          accepted_at?: string | null
          can_manage_students?: boolean
          can_manage_training?: boolean
          company_id?: string | null
          created_at?: string
          email: string
          expires_at?: string
          full_name: string
          id?: string
          invited_by?: string | null
          status?: Database["public"]["Enums"]["invite_status"]
          token: string
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          can_manage_students?: boolean
          can_manage_training?: boolean
          company_id?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          full_name?: string
          id?: string
          invited_by?: string | null
          status?: Database["public"]["Enums"]["invite_status"]
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "coach_invites_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          name: string
          plan: Database["public"]["Enums"]["company_plan"]
          slug: string | null
          status: string
          updated_at: string
        }
        Insert: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          name: string
          plan: Database["public"]["Enums"]["company_plan"]
          slug?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          billing_cycle?: Database["public"]["Enums"]["company_billing_cycle"]
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          name?: string
          plan?: Database["public"]["Enums"]["company_plan"]
          slug?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      company_members: {
        Row: {
          can_manage_students: boolean
          can_manage_training: boolean
          company_id: string
          created_at: string
          id: string
          role: Database["public"]["Enums"]["company_role"]
          user_id: string
        }
        Insert: {
          can_manage_students?: boolean
          can_manage_training?: boolean
          company_id: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["company_role"]
          user_id: string
        }
        Update: {
          can_manage_students?: boolean
          can_manage_training?: boolean
          company_id?: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["company_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      company_plan_history: {
        Row: {
          changed_by: string | null
          company_id: string
          created_at: string
          id: string
          new_plan: Database["public"]["Enums"]["company_plan"]
          origin: Database["public"]["Enums"]["company_plan_change_origin"]
          previous_plan: Database["public"]["Enums"]["company_plan"] | null
          reason: string | null
        }
        Insert: {
          changed_by?: string | null
          company_id: string
          created_at?: string
          id?: string
          new_plan: Database["public"]["Enums"]["company_plan"]
          origin: Database["public"]["Enums"]["company_plan_change_origin"]
          previous_plan?: Database["public"]["Enums"]["company_plan"] | null
          reason?: string | null
        }
        Update: {
          changed_by?: string | null
          company_id?: string
          created_at?: string
          id?: string
          new_plan?: Database["public"]["Enums"]["company_plan"]
          origin?: Database["public"]["Enums"]["company_plan_change_origin"]
          previous_plan?: Database["public"]["Enums"]["company_plan"] | null
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_plan_history_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      company_validity_history: {
        Row: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          changed_by: string | null
          company_id: string
          created_at: string
          id: string
          new_expires_at: string
          origin: Database["public"]["Enums"]["company_validity_change_origin"]
          previous_expires_at: string | null
          reason: string | null
        }
        Insert: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          changed_by?: string | null
          company_id: string
          created_at?: string
          id?: string
          new_expires_at: string
          origin: Database["public"]["Enums"]["company_validity_change_origin"]
          previous_expires_at?: string | null
          reason?: string | null
        }
        Update: {
          billing_cycle?: Database["public"]["Enums"]["company_billing_cycle"]
          changed_by?: string | null
          company_id?: string
          created_at?: string
          id?: string
          new_expires_at?: string
          origin?: Database["public"]["Enums"]["company_validity_change_origin"]
          previous_expires_at?: string | null
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_validity_history_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      email_logs: {
        Row: {
          created_at: string
          email_type: string
          error: string | null
          id: string
          provider_message_id: string | null
          recipient: string
          status: Database["public"]["Enums"]["email_status"]
        }
        Insert: {
          created_at?: string
          email_type: string
          error?: string | null
          id?: string
          provider_message_id?: string | null
          recipient: string
          status: Database["public"]["Enums"]["email_status"]
        }
        Update: {
          created_at?: string
          email_type?: string
          error?: string | null
          id?: string
          provider_message_id?: string | null
          recipient?: string
          status?: Database["public"]["Enums"]["email_status"]
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          bio: string | null
          brand_logo_url: string | null
          brand_primary_color: string | null
          brand_secondary_color: string | null
          created_at: string
          full_name: string | null
          goal_distance: string | null
          goal_level: number | null
          id: string
          onboarding_completed: boolean
          phone: string | null
          race_date: string | null
          runner_onboarding_completed: boolean
          specialty: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          bio?: string | null
          brand_logo_url?: string | null
          brand_primary_color?: string | null
          brand_secondary_color?: string | null
          created_at?: string
          full_name?: string | null
          goal_distance?: string | null
          goal_level?: number | null
          id: string
          onboarding_completed?: boolean
          phone?: string | null
          race_date?: string | null
          runner_onboarding_completed?: boolean
          specialty?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          bio?: string | null
          brand_logo_url?: string | null
          brand_primary_color?: string | null
          brand_secondary_color?: string | null
          created_at?: string
          full_name?: string | null
          goal_distance?: string | null
          goal_level?: number | null
          id?: string
          onboarding_completed?: boolean
          phone?: string | null
          race_date?: string | null
          runner_onboarding_completed?: boolean
          specialty?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      strava_activities: {
        Row: {
          average_heartrate: number | null
          average_pace_seconds_per_km: number | null
          average_speed_mps: number | null
          calories: number | null
          created_at: string
          distance_meters: number | null
          elapsed_time_seconds: number | null
          id: string
          max_heartrate: number | null
          moving_time_seconds: number | null
          name: string | null
          raw_payload: Json | null
          sport_type: string | null
          start_date: string | null
          strava_activity_id: string
          synced_at: string
          total_elevation_gain: number | null
          updated_at: string
          user_id: string
        }
        Insert: {
          average_heartrate?: number | null
          average_pace_seconds_per_km?: number | null
          average_speed_mps?: number | null
          calories?: number | null
          created_at?: string
          distance_meters?: number | null
          elapsed_time_seconds?: number | null
          id?: string
          max_heartrate?: number | null
          moving_time_seconds?: number | null
          name?: string | null
          raw_payload?: Json | null
          sport_type?: string | null
          start_date?: string | null
          strava_activity_id: string
          synced_at?: string
          total_elevation_gain?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          average_heartrate?: number | null
          average_pace_seconds_per_km?: number | null
          average_speed_mps?: number | null
          calories?: number | null
          created_at?: string
          distance_meters?: number | null
          elapsed_time_seconds?: number | null
          id?: string
          max_heartrate?: number | null
          moving_time_seconds?: number | null
          name?: string | null
          raw_payload?: Json | null
          sport_type?: string | null
          start_date?: string | null
          strava_activity_id?: string
          synced_at?: string
          total_elevation_gain?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      strava_oauth_states: {
        Row: {
          expires_at: string
          state: string
          user_id: string
        }
        Insert: {
          expires_at?: string
          state: string
          user_id: string
        }
        Update: {
          expires_at?: string
          state?: string
          user_id?: string
        }
        Relationships: []
      }
      students: {
        Row: {
          birth_date: string | null
          coach_id: string | null
          company_id: string | null
          created_at: string
          email: string | null
          full_name: string
          gender: string | null
          goal: string | null
          id: string
          injury_history: string | null
          level: Database["public"]["Enums"]["student_level"] | null
          notes: string | null
          phone: string | null
          target_distance: Database["public"]["Enums"]["target_distance"] | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          birth_date?: string | null
          coach_id?: string | null
          company_id?: string | null
          created_at?: string
          email?: string | null
          full_name: string
          gender?: string | null
          goal?: string | null
          id?: string
          injury_history?: string | null
          level?: Database["public"]["Enums"]["student_level"] | null
          notes?: string | null
          phone?: string | null
          target_distance?:
            | Database["public"]["Enums"]["target_distance"]
            | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          birth_date?: string | null
          coach_id?: string | null
          company_id?: string | null
          created_at?: string
          email?: string | null
          full_name?: string
          gender?: string | null
          goal?: string | null
          id?: string
          injury_history?: string | null
          level?: Database["public"]["Enums"]["student_level"] | null
          notes?: string | null
          phone?: string | null
          target_distance?:
            | Database["public"]["Enums"]["target_distance"]
            | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "students_coach_id_fkey"
            columns: ["coach_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "students_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      tests: {
        Row: {
          coach_id: string | null
          created_at: string
          duration_seconds: number | null
          id: string
          metadata: Json
          notes: string | null
          pace_seconds_per_km: number | null
          student_id: string
          test_date: string
          test_type: Database["public"]["Enums"]["test_type"]
        }
        Insert: {
          coach_id?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          metadata?: Json
          notes?: string | null
          pace_seconds_per_km?: number | null
          student_id: string
          test_date?: string
          test_type?: Database["public"]["Enums"]["test_type"]
        }
        Update: {
          coach_id?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          metadata?: Json
          notes?: string | null
          pace_seconds_per_km?: number | null
          student_id?: string
          test_date?: string
          test_type?: Database["public"]["Enums"]["test_type"]
        }
        Relationships: [
          {
            foreignKeyName: "tests_coach_id_fkey"
            columns: ["coach_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tests_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      training_plans: {
        Row: {
          coach_id: string | null
          created_at: string
          end_date: string | null
          id: string
          payload: Json
          plan_type: Database["public"]["Enums"]["plan_type"]
          start_date: string | null
          status: Database["public"]["Enums"]["plan_status"]
          student_id: string
          updated_at: string
        }
        Insert: {
          coach_id?: string | null
          created_at?: string
          end_date?: string | null
          id?: string
          payload?: Json
          plan_type: Database["public"]["Enums"]["plan_type"]
          start_date?: string | null
          status?: Database["public"]["Enums"]["plan_status"]
          student_id: string
          updated_at?: string
        }
        Update: {
          coach_id?: string | null
          created_at?: string
          end_date?: string | null
          id?: string
          payload?: Json
          plan_type?: Database["public"]["Enums"]["plan_type"]
          start_date?: string | null
          status?: Database["public"]["Enums"]["plan_status"]
          student_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "training_plans_coach_id_fkey"
            columns: ["coach_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "training_plans_student_id_fkey"
            columns: ["student_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      user_integrations: {
        Row: {
          access_token: string
          connected_at: string
          created_at: string
          disconnected_at: string | null
          expires_at: string | null
          id: string
          provider: string
          provider_user_id: string | null
          refresh_token: string
          scopes: string[] | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token?: string
          connected_at?: string
          created_at?: string
          disconnected_at?: string | null
          expires_at?: string | null
          id?: string
          provider: string
          provider_user_id?: string | null
          refresh_token?: string
          scopes?: string[] | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token?: string
          connected_at?: string
          created_at?: string
          disconnected_at?: string | null
          expires_at?: string | null
          id?: string
          provider?: string
          provider_user_id?: string | null
          refresh_token?: string
          scopes?: string[] | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      approve_coach_application: {
        Args: { _application_id: string }
        Returns: undefined
      }
      assign_runner_company: {
        Args: { _runner_user_id: string; _target_company_id?: string }
        Returns: {
          company_id: string
          student_id: string
        }[]
      }
      audit_coach_provisioning_db: {
        Args: never
        Returns: {
          detail: Json
          finding_code: string
          user_id: string
        }[]
      }
      backfill_coach_companies: {
        Args: never
        Returns: {
          action: string
          company_id: string
          user_id: string
        }[]
      }
      check_coach_provisioning_db: {
        Args: { _user_id: string }
        Returns: {
          detail: Json
          finding_code: string
        }[]
      }
      company_access_active: { Args: { _company_id: string }; Returns: boolean }
      company_billing_cycle_interval: {
        Args: { _cycle: Database["public"]["Enums"]["company_billing_cycle"] }
        Returns: string
      }
      company_plan_allows_new_training_plan: {
        Args: {
          _company_id: string
          _plan_type: Database["public"]["Enums"]["plan_type"]
        }
        Returns: boolean
      }
      create_coach_with_company: {
        Args: {
          _billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          _company_name: string
          _plan: Database["public"]["Enums"]["company_plan"]
          _user_id: string
        }
        Returns: {
          company_id: string
          company_name: string
          company_slug: string
        }[]
      }
      create_company_and_link_coach: {
        Args: {
          _billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          _coach_user_id: string
          _company_name: string
          _plan: Database["public"]["Enums"]["company_plan"]
          _student_ids?: string[]
        }
        Returns: {
          company_id: string
          company_name: string
          company_slug: string
          students_transferred: number
        }[]
      }
      create_company_for_runner: {
        Args: {
          _billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          _company_name: string
          _plan: Database["public"]["Enums"]["company_plan"]
          _runner_user_id: string
        }
        Returns: {
          company_id: string
          company_name: string
          company_slug: string
          student_id: string
        }[]
      }
      create_company_with_plan: {
        Args: {
          _billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          _name: string
          _plan: Database["public"]["Enums"]["company_plan"]
          _slug?: string
        }
        Returns: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          created_at: string
          expires_at: string
          id: string
          name: string
          plan: Database["public"]["Enums"]["company_plan"]
          slug: string
          status: string
        }[]
      }
      generate_unique_company_slug: { Args: { _name: string }; Returns: string }
      get_all_coaches: {
        Args: never
        Returns: {
          created_at: string
          email: string
          full_name: string
          has_role: boolean
          id: string
          students_count: number
        }[]
      }
      get_invite_by_token: {
        Args: { _token: string }
        Returns: {
          email: string
          expires_at: string
          full_name: string
          status: Database["public"]["Enums"]["invite_status"]
        }[]
      }
      get_my_access_status: {
        Args: never
        Returns: {
          company_id: string
          is_blocked: boolean
          is_global_admin: boolean
        }[]
      }
      get_students_last_activity: {
        Args: never
        Returns: {
          last_test_at: string
          student_id: string
        }[]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      is_company_member: {
        Args: { _company_id: string; _user_id: string }
        Returns: boolean
      }
      is_company_owner: {
        Args: { _company_id: string; _user_id: string }
        Returns: boolean
      }
      provision_approved_coach_database: {
        Args: {
          _application_id?: string
          _billing_cycle?: Database["public"]["Enums"]["company_billing_cycle"]
          _company_name?: string
          _plan?: Database["public"]["Enums"]["company_plan"]
          _user_id?: string
        }
        Returns: {
          application_approved: boolean
          application_id: string
          company_created: boolean
          company_id: string
          profile_created: boolean
          role_granted: boolean
          user_id: string
        }[]
      }
      reject_coach_application: {
        Args: { _application_id: string; _notes?: string }
        Returns: undefined
      }
      renew_company_access: {
        Args: {
          _billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          _company_id: string
          _reason?: string
        }
        Returns: {
          billing_cycle: Database["public"]["Enums"]["company_billing_cycle"]
          expires_at: string
          id: string
          name: string
          plan: Database["public"]["Enums"]["company_plan"]
          previous_expires_at: string
          slug: string
          status: string
          updated_at: string
        }[]
      }
      student_company_access_active: {
        Args: { _student_id: string }
        Returns: boolean
      }
      transfer_coach_to_company: {
        Args: {
          _coach_user_id: string
          _role: Database["public"]["Enums"]["company_role"]
          _student_ids?: string[]
          _target_company_id: string
        }
        Returns: {
          company_id: string
          role: Database["public"]["Enums"]["company_role"]
          students_transferred: number
          user_id: string
        }[]
      }
      update_company_plan: {
        Args: {
          _company_id: string
          _new_plan: Database["public"]["Enums"]["company_plan"]
          _reason?: string
        }
        Returns: {
          created_at: string
          id: string
          name: string
          plan: Database["public"]["Enums"]["company_plan"]
          slug: string
          status: string
          updated_at: string
        }[]
      }
      update_own_company_name: {
        Args: { _company_id: string; _new_name: string }
        Returns: {
          id: string
          name: string
          slug: string
        }[]
      }
    }
    Enums: {
      app_role: "admin" | "coach" | "runner"
      audit_event:
        | "invite_created"
        | "invite_revoked"
        | "invite_resent"
        | "invite_accepted"
        | "coach_created_manual"
        | "coach_role_removed"
        | "coach_updated_manual"
        | "admin_added"
        | "admin_removed"
        | "coach_added"
        | "coach_removed"
        | "runner_added"
        | "runner_removed"
        | "user_email_confirmed_manual"
        | "coach_provisioning_attempt"
      coach_application_status: "pending" | "approved" | "rejected"
      company_billing_cycle: "monthly" | "quarterly" | "semiannual" | "annual"
      company_plan: "basico" | "completo"
      company_plan_change_origin:
        | "company_creation"
        | "manual"
        | "coach_company_backfill"
      company_role: "owner" | "admin" | "coach"
      company_validity_change_origin:
        | "company_creation"
        | "manual_renewal"
        | "existing_company_backfill"
      email_status: "sent" | "failed"
      invite_status: "pending" | "accepted" | "revoked"
      plan_status: "ativa" | "concluida" | "arquivada"
      plan_type: "5km" | "10km" | "21km" | "42km"
      student_level: "iniciante" | "intermediario" | "avancado"
      target_distance: "5km" | "10km" | "21km" | "42km"
      test_type: "3km" | "5km" | "10km" | "outro"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      app_role: ["admin", "coach", "runner"],
      audit_event: [
        "invite_created",
        "invite_revoked",
        "invite_resent",
        "invite_accepted",
        "coach_created_manual",
        "coach_role_removed",
        "coach_updated_manual",
        "admin_added",
        "admin_removed",
        "coach_added",
        "coach_removed",
        "runner_added",
        "runner_removed",
        "user_email_confirmed_manual",
        "coach_provisioning_attempt",
      ],
      coach_application_status: ["pending", "approved", "rejected"],
      company_billing_cycle: ["monthly", "quarterly", "semiannual", "annual"],
      company_plan: ["basico", "completo"],
      company_plan_change_origin: [
        "company_creation",
        "manual",
        "coach_company_backfill",
      ],
      company_role: ["owner", "admin", "coach"],
      company_validity_change_origin: [
        "company_creation",
        "manual_renewal",
        "existing_company_backfill",
      ],
      email_status: ["sent", "failed"],
      invite_status: ["pending", "accepted", "revoked"],
      plan_status: ["ativa", "concluida", "arquivada"],
      plan_type: ["5km", "10km", "21km", "42km"],
      student_level: ["iniciante", "intermediario", "avancado"],
      target_distance: ["5km", "10km", "21km", "42km"],
      test_type: ["3km", "5km", "10km", "outro"],
    },
  },
} as const

